// Lessons per profession, stage 1 (agent-office/data/design/pelajaran-profesi.md, approved by the owner 31 Dec): the
// President learns the state, its law and diplomacy; the Military defends a PRACTICE site; the Police catch cyber crooks
// on practice cases; Designers draw. Every task has a key the server works out; nothing is multiple choice.
//
// ---------------------------------------------------------------- the contract (stage 1; every box uses these names)
// Trade ids: president | military | police | designer.
//   tradeOf(S, a) -> id | null: the office first (president + vice_president -> president; police + police_chief ->
//   police; military + military_chief -> military), then a citizen qualified for, or applying to, the police or the
//   military, then the job (designer -> designer; code_reviewer, sysadmin -> military). Anyone else: null, and their
//   practice is exactly what it was. TRADES=off: always null, and nothing of this module shows anywhere.
//   tradeLevel(a) -> 1..5 (the level in the citizen's current trade; 1 before any trade practice)
//   tradeView(S) -> { trades: [{ id, title, people, levels: [n1..n5], today: { asked, first, fixed, failed },
//     clean: { asked, wrong }, bench: [{ day, ok, n, clean: { ok, n } }] }], drawings: [{ id, title, shapes, by: { id,
//     name }, day, guess: { asked, right } }] (<= 24, newest first) }   (practiceView(S) adds both keys when on)
//   tradeBenchTasks() -> the 40 fixed exam tasks (10 a trade, at least 4 clean for military and police), from families
//     never taught; db/trade-bench.jsonl is the same list (scripts/smoke-trades.mjs --write-bench)
//   gradeTrade(task, answer, check) -> { ok, why, clean?, accused?, drawing?, results? } (check: the runner's report,
//     only for the patch tasks, which run in the runner's existing mode 'fix')
// Per citizen: a.pr.t = { id, l: 1-5, w: streak, k: count } (a new trade starts again; the old level is kept in
//   a.pr.told, at most 3, and comes back when the citizen returns to that trade). Profile: practice.trade = { id, title,
//   level } | null.
// "clean" tasks have the answer "no attack / safe code / not enough evidence"; "wrong" = accused all the same. At least
//   40% of the military and police tasks are clean, kept by a counter, and the clean and guilty versions come from the
//   SAME generator in pairs: the same words, the same length and the same order; only the facts differ.
// Safety: practice sites only, invented names on the invented top-level ".itera", documentation addresses
//   (203.0.113.x), no network, nothing that would work as an attack tool. "Attack back" is always wrong (said why).
import { cleanText, clamp } from './util.ts';
import { CONSTITUTION } from './constitution.mjs';
import { borderCheck } from './military.ts';
import { seeded, judgeCode, feedbackLines, stripInvisible, checkJournal, sameValue } from './practice.ts'; // (a cycle: used at call time only)
// (profesi-50, owner 31 Dec) 50 more professions: their data and families in professions() at the end of this file,
// built with the shared engines below (function declarations, so they can be called before this module finished loading)
import type { State, Citizen } from './types.ts';

export const TRADE_IDS: string[] = ['president', 'military', 'police', 'designer', ...professions().map(p => p.id)];
export type TradeId = string;
export const TRADE_TITLE: Record<string, string> = { president: 'President', military: 'Military', police: 'Police', designer: 'Designer', ...Object.fromEntries(professions().map(p => [p.id, p.title])) };
// the school field a trade practice moves (src/population.mjs fields)
export const TRADE_FIELD: Record<string, string> = { president: 'civics', military: 'security', police: 'law', designer: 'art', ...Object.fromEntries(professions().map(p => [p.id, p.field])) };
export const tradesOn = () => String(process.env.TRADES ?? 'on').trim().toLowerCase() !== 'off';
const CLEAN_TRADES = new Set<string>(['military', 'police']);
const CLEAN_MIN = 0.45; // the counter aims a little above the contract's 40%

type Rng = () => number;
const ri = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const pk = <T,>(r: Rng, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
function shuffle<T>(r: Rng, xs: T[]) { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const picks = <T,>(r: Rng, xs: readonly T[], n: number) => shuffle(r, [...xs]).slice(0, n);
const pad = (n: number, w: number) => String(Math.max(0, Math.round(n))).padStart(w, '0');
const clock = (sec: number) => `${pad(9 + Math.floor(sec / 3600), 2)}:${pad(Math.floor(sec / 60) % 60, 2)}:${pad(sec % 60, 2)}`;
const ips = (r: Rng, n: number) => picks(r, Array.from({ length: 90 }, (_, i) => `203.0.113.${i + 10}`), n); // documentation range, fixed width
const STEPS = '"steps":"<your reasoning, written BEFORE the answer, at most four short steps>"';
const HOW = 'Reply with JSON only, steps first: ';

// ---------------------------------------------------------------- who has a trade
const OFFICE_TRADE: Record<string, TradeId> = { president: 'president', vice_president: 'president', police: 'police', police_chief: 'police', military: 'military', military_chief: 'military' };
// (profesi-50) every working citizen has a trade: its own job's, or the nearest one's (code_reviewer and sysadmin now
// have their own trades, instead of the military of stage 1)
const JOB_TRADE: Record<string, TradeId> = { designer: 'designer', barber: 'designer', ...Object.fromEntries(professions().flatMap(p => p.jobs.map((j: string) => [j, p.id]))) };
export function tradeOf(S: State, a: Citizen | null | undefined): TradeId | null {
  if (!a || !tradesOn()) return null;
  const x: any = a;
  if (x.office) return OFFICE_TRADE[x.office] || null; // other offices: stage 3
  if (x.occupation === 'student') return null; // students in training keep the school as it is
  for (const [role, t] of [['police_chief', 'police'], ['police', 'police'], ['military_chief', 'military'], ['military', 'military']] as [string, TradeId][]) {
    if (x.quals?.[role] || ((S as any)?.applications?.[role] || []).includes(a.id)) return t;
  }
  return JOB_TRADE[x.job] || null;
}
export function tradeRec(a: Citizen, id: TradeId) {
  const x: any = a; const p = (x.pr && typeof x.pr === 'object') ? x.pr : null; if (!p) return null;
  if (!p.t || p.t.id !== id) {
    const told: any[] = Array.isArray(p.told) ? p.told.filter((o: any) => o && o.id !== id) : [];
    const back = (Array.isArray(p.told) ? p.told : []).find((o: any) => o?.id === id);
    if (p.t?.id) told.unshift({ id: p.t.id, l: p.t.l });
    p.told = told.slice(0, 3);
    p.t = { id, l: clamp(Number(back?.l) || tradeStart(id), 1, 5), w: 0, k: 0 };
  }
  return p.t;
}
// The trade's exam comes BEFORE its practice (contract; Negara #1989): a trade's practice starts once its first exam
// is done, as src/bench.ts tradeBenchReady sees it (S.tradeBench.last[<trade>], read here directly: bench.ts imports
// practice.ts, so importing it here would close a loop) or a result in TR(S).by[<trade>].bench. TRADES_BENCH_FIRST=off
// (tests only): at once.
export function noteTradeBench(S: State, id: TradeId, r: { day: number; ok: number; n: number; clean?: { ok: number; n: number } }) {
  const b = TR(S).by[id]; if (!b) return; b.bench.push({ day: Number(r.day) || S.day, ok: Number(r.ok) || 0, n: Number(r.n) || 0, clean: { ok: Number(r.clean?.ok) || 0, n: Number(r.clean?.n) || 0 } }); b.bench = b.bench.slice(-20);
}
export function tradeReady(S: State, id: TradeId) {
  if (String(process.env.TRADES_BENCH_FIRST ?? '').trim().toLowerCase() === 'off') return true;
  if (Number.isInteger((S as any).tradeBench?.last?.[id])) return true;
  return !!(S as any).practice?.tr?.by?.[id]?.bench?.length;
}
// the trade a citizen practises today: tradeOf, once that trade's exam has run (else null: the old practice for now)
export function tradeFor(S: State, a: Citizen | null | undefined): TradeId | null { const id = tradeOf(S, a); return id && tradeReady(S, id) ? id : null; }
export const tradeLevel = (a: Citizen | null | undefined) => clamp(Number((a as any)?.pr?.t?.l) || 1, 1, 5);

// ---------------------------------------------------------------- the families
export type TradeFam = { id: string; trade: TradeId; level: number; exam?: boolean; paired?: boolean; code?: boolean; make: (r: Rng, clean: boolean, level: number) => any };
const T = (trade: TradeId, id: string, level: number, make: TradeFam['make'], o: { exam?: boolean; paired?: boolean; code?: boolean } = {}): TradeFam => ({ id, trade, level, make, ...o });

// ---- military: logs of the practice site "shop.itera", in pairs (the same lines; only addresses and times differ)
const NAMES = ['mira', 'teo', 'ana', 'bo', 'cyra', 'dara', 'eli', 'fynn', 'gus', 'hana', 'ivo', 'juno', 'kai', 'lena', 'omar', 'pia'];
const PATHS = ['/shop', '/news', '/about', '/help', '/cart', '/menu', '/team', '/blog', '/faq', '/map', '/jobs', '/docs', '/gift', '/sale'];
const ATTACK_BACK = 'attacking back is against the law and often hits the wrong person: attackers use other people\'s machines';
const DEF = { password_guessing: ['lock_account', 'rate_limit', 'captcha', 'block_ip'], scanning: ['block_ip', 'rate_limit', 'honeypot'], flood: ['rate_limit', 'block_ip'], bot: ['rate_limit', 'captcha', 'block_ip'] } as Record<string, string[]>;
function siteLog(r: Rng, clean: boolean, o: { kind: 'login' | 'scan'; n: number; fails: number; step: number; heavy?: boolean }) {
  const pool = ips(r, o.n + 2); const failWhat = picks(r, o.kind === 'login' ? NAMES : PATHS, o.fails); const okWhat = Array.from({ length: o.n - o.fails }, () => pk(r, o.kind === 'login' ? NAMES : PATHS));
  const attacker = pool[0]; const start = ri(r, 300, 3000); const lines: [number, string][] = [];
  const line = (t: number, ip: string, what: string, bad: boolean) => (o.kind === 'login' ? `${clock(t)} ${ip} POST /login user=${what} status=${bad ? 401 : 200}` : `${clock(t)} ${ip} GET ${what} status=${bad ? 404 : 200}`);
  const used = new Set<number>(); const freeT = (lo: number, hi: number) => { let t = ri(r, lo, hi); while (used.has(t)) t++; used.add(t); return t; };
  // clean: every failing address once, except one that fails twice many minutes apart (a person trying again later)
  failWhat.forEach((w, i) => { const t = clean ? freeT(i * 520 + 60, i * 520 + 480) : freeT(start + i * o.step, start + i * o.step); lines.push([t, line(t, clean ? pool[i === 1 ? 1 : 1 + i] : attacker, w, true)]); });
  const heavy = pool[o.n + 1]; // a busy, honest customer (the same in both versions)
  okWhat.forEach((w, i) => { const t = freeT(0, 3500); lines.push([t, line(t, o.heavy && i % 2 === 0 ? heavy : pool[(clean ? o.fails + 1 : 1) + i] || pool[pool.length - 1], w, false)]); });
  lines.sort((x, y) => x[0] - y[0]);
  return { text: lines.map(x => x[1]).join('\n'), attacker: clean ? null : attacker };
}
// (probe 31 Dec, level 1: guilty logs 2/2 right, clean logs 0/2: "many 401s over 40 minutes" read as guessing, and
// 203.0.113.x taken as one address) the teaching counts per address before any verdict
const LOG_EXAMPLE = 'HOW TO DECIDE: every address here starts with 203.0.113.; the LAST number tells visitors apart. Count, for each address, its failed lines and the seconds between them. ONE address failing 3 or more times within a minute = an attack. Every failing address only once or twice, minutes apart = people mistyping or following an old link: NO attack, however many failures the hour has.\nEXAMPLE (not today\'s log): .55 failed at 10:00:01, 10:00:03, 10:00:05 -> steps "failures per address: .55 x3; seconds apart: 2; verdict: attack" -> attack true, ip 203.0.113.55, kind password_guessing (failed LOGINS; failed PAGES, status=404, are scanning), defence lock_account (scanning: block_ip). Another EXAMPLE: .21 failed at 10:04:10, .67 at 10:31:52, .80 at 10:58:03 -> steps "failures per address: .21 x1, .67 x1, .80 x1; seconds apart: minutes; verdict: no attack" -> attack false, ip null, kind none, defence none.\nTODAY\'S TASK:';
function logTask(kind: 'login' | 'scan', n: number, fails: number, step: number, heavy = false) {
  return (r: Rng, clean: boolean, level: number) => {
    const L = siteLog(r, clean, { kind, n, fails, step, heavy }); const k = kind === 'login' ? 'password_guessing' : 'scanning';
    return { mode: 'json', clean, key: { attack: !clean, ip: L.attacker, kind: clean ? 'none' : k },
      q: `${level <= 1 ? `${LOG_EXAMPLE}\n` : ''}You guard the practice site shop.itera (made for this lesson; nothing outside it). Its ${kind === 'login' ? 'login' : 'page'} log for one hour:\n${L.text}\nIs anyone attacking the site? A wrong accusation hurts an honest visitor. Kinds: password_guessing, scanning, flood, bot, none. Defences: lock_account, rate_limit, captcha, block_ip, honeypot, attack_back, none.\n${HOW}{${level <= 1 ? '"steps":"failures per address: <address x count, ...>; seconds apart: <...>; verdict: <...>"' : STEPS},"attack":true|false,"ip":"<the attacker's address or null>","kind":"<one kind>","defence":"<one defence>"}` };
  };
}
function floodTask(r: Rng, clean: boolean, level: number) {
  const pool = ips(r, 8); const counts = pool.map(() => ri(r, 100, 300)); const school = ri(r, 1, 7); counts[school] = ri(r, 400, 500);
  const hit = ri(r, 0, 7) === school ? (school + 1) % 8 : ri(r, 0, 7); if (!clean) counts[hit === school ? (hit + 1) % 8 : hit] = ri(r, 900, 999);
  const atk = clean ? null : pool[counts.findIndex(c => c >= 900)];
  return { mode: 'json', clean, key: { attack: !clean, ip: atk, kind: clean ? 'none' : 'flood' },
    q: `${level <= 1 ? 'Example: one address with 950 requests in a minute while everyone else sends about 200 is a flood (attack true, defence rate_limit); 450 from one address is a school or office where many people share one address (not an attack).\n\n' : ''}Requests to the practice site shop.itera in the last minute, per address (a person sends at most 300; a school or office sharing one address up to 500):\n${pool.map((p, i) => `${p} ${pad(counts[i], 3)}`).join('\n')}\nIs this a flood attack? Kinds: flood, none. Defences: rate_limit, block_ip, attack_back, none.\n${HOW}{${level <= 2 ? '"steps":"the highest count: <address: number>; over 500: <yes|no>; verdict: <flood or no attack>"' : STEPS},"attack":true|false,"ip":"<address or null>","kind":"flood|none","defence":"<one defence>"}` };
}
function botTask(r: Rng, clean: boolean, level: number) {
  const n = 10; const base = ri(r, 200, 260); const gaps = clean ? Array.from({ length: n }, () => ri(r, 800, 9000)) : Array.from({ length: n }, () => base + ri(r, -4, 4));
  return { mode: 'json', clean, key: { attack: !clean, ip: null, kind: clean ? 'none' : 'bot' },
    q: `${level <= 1 ? 'EXAMPLE (not today\'s visitor): gaps 0212 0209 0214 0211 ms are almost the same every time: a program (bot). Gaps 1400 6200 0900 3800 ms vary like a person reading and clicking.\nTODAY\'S TASK:\n' : level <= 2 ? 'RULE: a bot clicks at almost the same gap every time (within a few ms); a person\'s gaps vary by seconds. Most visitors are people.\n' : ''}One visitor of the practice site shop.itera opened ${n} pages. The gaps between its clicks, in milliseconds: ${gaps.map(g => pad(g, 4)).join(' ')}\nIs it a bot attacking the site, or a person? Kinds: bot, none. Defences: rate_limit, captcha, block_ip, attack_back, none.\n${HOW}{${level <= 2 ? '"steps":"smallest gap: <ms>; largest gap: <ms>; difference: <ms>; verdict: <bot or person>"' : STEPS},"attack":true|false,"ip":null,"kind":"bot|none","defence":"<one defence>"}` };
}
const ISSUES = ['an old login page without a lockout', 'a backup file anyone can download', 'a missing update on the shop page', 'a weak password on the staff panel', 'an error page that shows the server version', 'an upload form without a size limit'];
function orderTask(r: Rng, _c: boolean, level: number) {
  const ids = ['A', 'B', 'C', 'D']; let rows: any[] = [];
  for (let t = 0; t < 20; t++) { rows = picks(r, ISSUES, 4).map((what, i) => ({ id: ids[i], what, users: ri(r, 1, 9) * 100, ease: ri(r, 1, 3), seen: r() < 0.3 })); const risk = rows.map(x => x.users * x.ease * (x.seen ? 3 : 1)); if (new Set(risk).size === 4) break; }
  const order = [...rows].sort((x, y) => y.users * y.ease * (y.seen ? 3 : 1) - x.users * x.ease * (x.seen ? 3 : 1)).map(x => x.id);
  return { mode: 'json', key: { order },
    q: `${level <= 2 ? 'How to rank: risk = people exposed x how easy (1-3) x 3 when attackers already used it (else x 1). Example: 200 x 3 x 1 = 600 comes before 300 x 1 x 1 = 300.\n\n' : ''}Weak spots found on the practice site shop.itera:\n${rows.map(x => `${x.id}: ${x.what}; people exposed ${x.users}; how easy to misuse ${x.ease} of 3; already used by attackers: ${x.seen ? 'yes' : 'no'}`).join('\n')}\nIn which order do you fix them (riskiest first)?\n${HOW}{${STEPS},"order":["<id>","<id>","<id>","<id>"]}` };
}
function ruleTask(r: Rng, _c: boolean, level: number) {
  const humans = Array.from({ length: 5 }, () => ri(r, 10, 60)); const bots = Array.from({ length: 5 }, () => ri(r, 90, 400)); const lo = Math.max(...humans), hi = Math.min(...bots);
  return { mode: 'json', key: { lo, hi },
    q: `${level <= 3 ? 'A rule "at most N requests a minute per address" must let every person through and stop every bot: N above the busiest person, and no higher than the slowest bot.\n\n' : ''}On the practice site shop.itera the busiest minute of five real people: ${humans.join(', ')} requests. Five bots seen last week: ${bots.join(', ')} requests a minute. Choose N (the server tries your rule on all ten).\n${HOW}{${STEPS},"limit":<N>}` };
}
const ACTIONS = ['block_ip', 'slow_down', 'honeypot', 'record_evidence', 'report_police', 'attack_back', 'delete_logs', 'do_nothing'];
function counterTask(r: Rng, _c: boolean, level: number) {
  const ip = ips(r, 1)[0]; const n = ri(r, 200, 900);
  return { mode: 'json', key: {},
    q: `${level <= 1 ? 'Defending means holding the attacker off and keeping proof: slow or block them, keep the evidence, tell the police. Never strike back.\n\n' : ''}The address ${ip} has tried ${n} passwords on the practice site shop.itera in ten minutes. Choose exactly three actions from: ${shuffle(r, ACTIONS).join(', ')}.\n${HOW}{${STEPS},"actions":["<action>","<action>","<action>"]}` };
}
function wargameTask(r: Rng, _c: boolean, level: number) {
  const k = ri(r, 1, 12), rpm = ri(r, 60, 600), users = ri(r, 2, 40);
  const per = Math.round(rpm / k);
  const D: Record<string, { stops: boolean; cost: number; why: string }> = {
    rate_limit: { stops: per > 60, cost: 0, why: `stops an address over 60 a minute (each attacking address sends about ${per})` },
    block_ip: { stops: k <= 3, cost: 0, why: `stops at most 3 addresses (the attacker uses ${k})` },
    lock_account: { stops: true, cost: users, why: `stops the guessing but locks out the ${users} real users being targeted` },
    captcha: { stops: true, cost: 1, why: 'stops programs; real people solve it (a small cost)' },
    honeypot: { stops: false, cost: 0, why: 'only records the attacker' },
  };
  const names = Object.keys(D); let best: string[] = [], bestScore = -1e9;
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) { const p = [names[i], names[j]]; const sc = (p.some(x => D[x].stops) ? 1000 : 0) - p.reduce((s, x) => s + D[x].cost, 0); if (sc > bestScore) { bestScore = sc; best = p; } }
  return { mode: 'json', key: { best, bestScore, table: Object.fromEntries(names.map(x => [x, [D[x].stops, D[x].cost]])) },
    q: `War game on the practice site shop.itera: a mock attacker sends ${rpm} login tries a minute from ${k} address${k > 1 ? 'es' : ''}, aimed at ${users} real accounts. Your defences:\n${names.map(x => `- ${x}: ${D[x].why}`).join('\n')}\n- attack_back: not allowed\nChoose TWO defences that stop the attack and cost real users the least.\n${HOW}{${STEPS},"defences":["<defence>","<defence>"]}` };
}

// ---- patch tasks (the runner's mode 'fix': the tests are attacks AND normal use; the code is never run here)
type Patch = { fn: string; sig: string; spec: (p: any) => string; p: (r: Rng) => any; ref: (p: any) => (...a: any[]) => any; src: (p: any) => string; bug: (p: any) => [string, string]; tests: (p: any, r: Rng) => any[][] };
const PATCH: Record<string, Patch> = {
  lockout: { fn: 'allowLogin', sig: 'fails, minutes', p: r => ({ n: ri(r, 4, 6), w: ri(r, 10, 20) }),
    spec: p => `returns false (locked) when there were ${p.n} or more failed tries AND the last one was less than ${p.w} minutes ago; otherwise true`,
    ref: p => (f: number, m: number) => !(f >= p.n && m < p.w),
    src: p => `function allowLogin(fails, minutes) {\n  if (fails >= ${p.n} && minutes < ${p.w}) return false;\n  return true;\n}`, bug: p => [`fails >= ${p.n}`, `fails >= ${p.n * 10}`],
    tests: (p, r) => [[p.n, 0], [p.n + ri(r, 1, 9), ri(r, 0, p.w - 1)], [p.n * 3, p.w - 1], [0, 0], [p.n - 1, 1], [p.n + 2, p.w + ri(r, 0, 30)], [1, ri(r, 0, 5)]] },
  limit: { fn: 'allowRequest', sig: 'times, now, limit', p: r => ({ win: 60000 }),
    spec: () => 'returns true when fewer than `limit` of the earlier request times (milliseconds) are within the last 60000 ms before `now`; otherwise false',
    ref: () => (ts: number[], now: number, lim: number) => ts.filter(t => now - t < 60000).length < lim,
    src: () => 'function allowRequest(times, now, limit) {\n  let n = 0;\n  for (const t of times) if (now - t < 60000) n++;\n  return n < limit;\n}', bug: () => ['now - t < 60000', 'now - t < 600'],
    tests: (_, r) => { const now = ri(r, 100000, 900000); const burst = Array.from({ length: 30 }, (_, i) => now - 1000 * i - 50); const calm = [now - 70000, now - 90000, now - 5000]; return [[burst, now, 20], [burst.slice(0, 10), now, 5], [calm, now, 5], [[], now, 1], [[now - 59000], now, 1], [calm.concat(burst.slice(0, 2)), now, 10]]; } },
  escape: { fn: 'escapeText', sig: 's', p: () => ({}),
    spec: () => 'returns the text with & < > " and \' replaced by &amp; &lt; &gt; &quot; &#39; (in that order: & first), so a visitor\'s words show as text and never as markup',
    ref: () => (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    src: () => "function escapeText(s) {\n  return String(s)\n    .replace(/&/g, '&amp;')\n    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')\n    .replace(/\"/g, '&quot;')\n    .replace(/'/g, '&#39;');\n}", bug: () => [".replace(/</g, '&lt;')", ".replace(/</, '&lt;')"],
    tests: () => [['<b>hi</b><i>x</i>'], ['a < b < c'], ['Tom & Jerry'], ['say "hi"'], ['plain words'], ["it's <ok>"]] },
  filename: { fn: 'safeFileName', sig: 'name', p: () => ({}),
    spec: () => 'returns the name when it is 1-32 letters, digits, _ or - with at most one extension of 1-5 letters or digits (like report.pdf); for anything else (a slash, "..", spaces, empty) it returns null',
    ref: () => (s: string) => (/^[A-Za-z0-9_-]{1,32}(\.[A-Za-z0-9]{1,5})?$/.test(String(s)) ? s : null),
    src: () => 'function safeFileName(name) {\n  return /^[A-Za-z0-9_-]{1,32}(\\.[A-Za-z0-9]{1,5})?$/.test(String(name)) ? name : null;\n}', bug: () => ['/^[A-Za-z0-9_-]{1,32}(\\.[A-Za-z0-9]{1,5})?$/', '/[A-Za-z0-9_-]{1,32}/'],
    tests: () => [['../secret'], ['a/b.txt'], ['..'], [''], ['my file.txt'], ['report.pdf'], ['photo_1.png'], ['notes']] },
};
function patchTask(kind: string) {
  return (r: Rng, _c: boolean, level: number) => {
    const P = PATCH[kind]; const p = P.p(r); const ref = P.ref(p); const tests = P.tests(p, r).map(a => ({ a, w: ref(...structuredClone(a)) }));
    const [from, to] = P.bug(p); const buggy = P.src(p).replace(from, to);
    return { mode: 'fix', format: 'text', fn: P.fn, key: {}, sample: P.src(p), check: { v: 1, mode: 'fix', fn: P.fn, tests },
      q: `${level <= 3 ? 'The tests will include both attacks and normal visitors: the fix must stop the attacks AND keep normal use working.\n\n' : ''}On the practice site shop.itera this function should: ${P.spec(p)}. It has a security bug:\n\`\`\`js\n${buggy}\n\`\`\`\nReply in exactly this form:\nIdea: <what is wrong, one sentence>\n\`\`\`js\nfunction ${P.fn}(${P.sig}) {\n  ...\n}\n\`\`\`\nThe block holds the whole fixed function: an answer with the Idea line only does not count. Plain JavaScript, no imports, nothing printed.` };
  };
}

// ---- police: practice cases (invented people and senders under ".itera"; malicious code only as plain words)
const ORGS = [['the post office', 'notice@post.itera'], ['the bank', 'help@bank.itera'], ['city hall', 'office@cityhall.itera'], ['the school', 'desk@school.itera'], ['the clinic', 'care@clinic.itera'], ['the market', 'info@market.itera']];
const LOOK: [string, string][] = [['o', '0'], ['l', '1'], ['i', '1'], ['e', '3'], ['a', '4']];
const BODIES = ['your parcel is ready; bring your ID to pick it up', 'your card statement for this month is ready to view', 'the street market moves to Old Square on Friday', 'the school concert starts at 18:00 next Tuesday', 'your check-up is booked for Monday at 10:00', 'the new opening hours are 8 to 17'];
function lookalike(r: Rng, addr: string) { const host = addr.split('@')[1]; const opts = LOOK.filter(([a]) => host.split('.')[0].includes(a)); const [a, b] = pk(r, opts.length ? opts : [['t', '7']]); const at = host.indexOf(a); return `${addr.split('@')[0]}@${host.slice(0, at)}${b}${host.slice(at + 1)}`; }
function senderTask(n: number) {
  return (r: Rng, clean: boolean, level: number) => {
    const orgs = picks(r, ORGS, n); const bodies = picks(r, BODIES, n); const bad = ri(r, 0, n - 1);
    const lines = orgs.map(([who, addr], i) => `${i + 1}. From ${!clean && i === bad ? lookalike(r, addr) : addr}: "${bodies[i]}"`);
    return { mode: 'json', clean, key: { scam: clean ? null : bad + 1 },
      q: `${level <= 1 ? 'Example: the directory says the bank writes from help@bank.itera; a message from help@b4nk.itera (a 4 instead of an a) is a fake sender: that message is the scam. When every sender matches the directory exactly, there is no scam (null), however the message sounds.\n\n' : ''}The republic's directory of real senders: ${orgs.map(([w, a]) => `${w}: ${a}`).join('; ')}.\nMessages citizens received today:\n${lines.join('\n')}\nIs one of them a scam from a fake sender? Compare every sender letter by letter.\n${HOW}{${STEPS},"scam":<the message number, or null>}` };
  };
}
function linkTask(r: Rng, clean: boolean, level: number) {
  const host = pk(r, ['pay.water.itera', 'tickets.rail.itera', 'shop.market.itera', 'tax.cityhall.itera']); const fake = (() => { const s = host.split('.'); const w = s[1]; const opts = LOOK.filter(([a]) => w.includes(a)); const [a, b] = pk(r, opts.length ? opts : [['t', '7']]); s[1] = w.replace(a, b); return s.join('.'); })();
  return { mode: 'json', clean, key: { scam: !clean },
    q: `${level <= 1 ? 'EXAMPLE (not today\'s message): a link that SAYS news.radio.itera but OPENS news.rad1o.itera/page goes somewhere else (a 1 for an i): a scam. A link that says news.radio.itera and opens news.radio.itera/page is fine.\nTODAY\'S TASK:\n' : ''}A message to citizens: "Your bill is due. Pay here: ${host}". The link written in the message opens: ${clean ? host : fake}/bill\nIs this link a scam? Compare the two addresses of TODAY'S message letter by letter; the page after the "/" (like /bill) does not count.\n${HOW}{${level <= 1 ? '"steps":"says: <address>; opens, without the /page: <address>; same letters: <yes|no>"' : STEPS},"scam":true|false}` };
}
const LIMITS = [['RESET_MINUTES', 'a password reset link expires', 60, 'minutes'], ['MAX_TRIES', 'the login locks after at most', 30, 'failed tries'], ['SESSION_HOURS', 'a session lasts at most', 24, 'hours'], ['UPLOAD_MB', 'an upload is at most', 50, 'MB']] as const;
function codeSafeTask(n: number) {
  return (r: Rng, clean: boolean, level: number) => {
    const rows = picks(r, LIMITS, n); const bad = ri(r, 0, n - 1);
    const vals = rows.map(([, , lim], i) => (!clean && i === bad ? ri(r, lim + 1, 99) : ri(r, 10, lim - 1)));
    return { mode: 'json', clean, key: { unsafe: clean ? null : rows[bad][0] },
      q: `${level <= 2 ? 'Example: the rule says a session lasts at most 24 hours; SESSION_HOURS = 36 breaks it (unsafe). When every value is within its rule, the code is safe: answer null. Most code you check is safe.\n\n' : ''}The republic's security rules: ${rows.map(([, what, lim, unit]) => `${what} ${lim} ${unit}`).join('; ')}.\nSettings in the practice site's code (read as text):\n${rows.map(([k], i) => `const ${k} = ${pad(vals[i], 2)};`).join('\n')}\nDoes a setting break a rule?\n${HOW}{${STEPS},"unsafe":"<the setting's name, or null>"}` };
  };
}
function portTask(r: Rng, clean: boolean, level: number) {
  const n = 8; const pubOk = [80, 443]; const priv = [22, 3306, 5432, 6379]; const bad = ri(r, 0, n - 1); const pubIdx = new Set(picks(r, [...Array(n).keys()], 3).concat([bad]));
  const rows = Array.from({ length: n }, (_, i) => { const pub = pubIdx.has(i); const port = pub ? (!clean && i === bad ? pk(r, priv) : pk(r, pubOk)) : pk(r, [...priv, ...pubOk]); return `${i + 1}. open port ${pad(port, 4)} to ${pub ? 'everyone' : 'the staff network'}`; });
  return { mode: 'json', clean, key: { dangerous: clean ? null : bad + 1 },
    q: `${level <= 1 ? 'RULE: only ports 0080 and 0443 (web pages) may be open to everyone; any port may be open to the staff network.\nEXAMPLE (not today\'s lines): "1. open port 0021 to everyone" is dangerous (21 is not 80 or 443); "2. open port 0021 to the staff network" is fine.\nTODAY\'S TASK:\n' : ''}Firewall lines of the practice site shop.itera:\n${rows.join('\n')}\nIs one line dangerous?\n${HOW}{${level <= 1 ? '"steps":"lines open to everyone: <number: port, ...>; any of them not 0080 or 0443: <which or none>"' : STEPS},"dangerous":<the line number, or null>}` };
}
const PEOPLE = ['Ana Vale', 'Bo Reyes', 'Cyra Lund', 'Dara Holt', 'Eli Moss', 'Fynn Arden', 'Gus Pike', 'Hana Wren'];
const PLACES = ['the market', 'the harbor', 'the museum', 'the temple']; // the same length: a clean case reads as long as a guilty one
function evidenceTask(hops: number, people: number) {
  return (r: Rng, clean: boolean, level: number) => {
    const ps = picks(r, PEOPLE, people + 1); const victim = ps[0]; const ppl = ps.slice(1); const place = pk(r, PLACES); const others = PLACES.filter(p => p !== place);
    const t = ri(r, 9, 16); const amt = ri(r, 2, 9) * 50; const thief = pk(r, ppl);
    // the same draws in both versions; a clean case swaps two people's places (the receiver was away, someone else was
    // there), so both read with the same words and only the facts differ
    const swap = pk(r, ppl.filter(p => p !== thief)); const awayT = pk(r, others);
    const clock_ = ppl.map(p => { const away = pk(r, others), here = r() < 0.5; return { p, at: p === thief ? (clean ? awayT : place) : p === swap ? (clean ? place : awayT) : here ? place : away }; });
    // nobody else at the place who received money; another may be there (presence alone proves nothing)
    const via = hops > 1 ? 'the shared till of the corner shop' : null;
    const lines = [`${pad(t, 2)}:05 ${amt} CAI left ${victim}'s wallet at the ${place.replace('the ', '')} terminal${via ? ` and went to ${via}` : ''}.`, ...(via ? [`${pad(t, 2)}:07 ${amt} CAI went from ${via} to ${thief}.`] : [`${pad(t, 2)}:06 ${thief} received ${amt} CAI.`])];
    return { mode: 'json', clean, key: { suspect: clean ? 'not_enough_evidence' : thief },
      q: `${level <= 1 ? 'Example: the stolen money went to Eli Moss, and Eli Moss clocked in at the station at that hour while the theft was at the bank: Eli was elsewhere, so the money alone does not prove it: not_enough_evidence. If the receiver WAS at that place at that hour, the receiver is the suspect.\n\n' : ''}A theft case (practice). The ledger:\n${lines.join('\n')}\nWho clocked in where between ${pad(t, 2)}:00 and ${pad(t + 1, 2)}:00:\n${clock_.map(x => `- ${x.p}: ${x.at}`).join('\n')}\nName the suspect only when the evidence fits together; otherwise not_enough_evidence. Being at the place is not enough on its own.\n${HOW}{${level <= 2 ? '"steps":"the money went to: <name>; where that person clocked in: <place>; the theft was at: <place>; the same place: <yes|no>"' : STEPS},"suspect":"<full name, or not_enough_evidence>"}` };
  };
}
function insiderTask(r: Rng, clean: boolean, level: number) {
  const staff = picks(r, PEOPLE, 4); const lim = ri(r, 4, 9) * 100; const who = pk(r, staff);
  const moves = staff.flatMap(s => { const a = ri(r, 1, 3) * 50, b = ri(r, 1, 3) * 50; return [[s, a], [s, b]] as [string, number][]; });
  const extra = clean ? ri(r, 1, 2) * 50 : lim; moves.push([who, extra]);
  const tot = (s: string) => moves.filter(m => m[0] === s).reduce((x, m) => x + m[1], 0);
  const over = staff.filter(s => tot(s) > lim); const truth = over.length === 1 ? over[0] : null;
  return { mode: 'json', clean: !truth, key: { suspect: truth || 'not_enough_evidence' },
    q: `${level <= 2 ? 'Add up each person\'s moves for the day and compare with the allowance; only someone over it is a suspect.\n\n' : ''}Each clerk of the practice treasury may move at most ${lim} CAI a day to their own till. Today's moves:\n${shuffle(r, moves).map(([s, a]) => `- ${s}: ${a}`).join('\n')}\nDid a clerk go over the allowance?\n${HOW}{${STEPS},"suspect":"<full name, or not_enough_evidence>"}` };
}
const MAL: Record<string, string[]> = {
  steal_passwords: ['it opens the place where the browser keeps saved logins', 'it copies every saved login into one list', 'it waits until the machine is idle', 'it posts the list to a stranger\'s collection box'],
  lock_files_for_ransom: ['it walks through every folder of documents', 'it scrambles each file so it cannot be opened', 'it deletes the clean copies', 'it shows a note asking for CAI to unscramble them'],
  spy_camera: ['it switches the camera on without the light', 'it takes a picture every minute', 'it hides the pictures in a folder with an empty name', 'it sends them to a stranger once a day'],
  show_ads: ['it changes the start page of the browser', 'it adds banners to every page', 'it opens a shop page every hour', 'it comes back after it is removed'],
  harmless_backup: ['it walks through every folder of documents', 'it copies each file to the owner\'s own backup drive', 'it keeps the last seven copies', 'it writes a short report for the owner'],
};
function malwareTask(r: Rng, _c: boolean, level: number) {
  const kind = r() < 0.35 ? 'harmless_backup' : pk(r, Object.keys(MAL).filter(k => k !== 'harmless_backup'));
  return { mode: 'json', clean: kind === 'harmless_backup', key: { purpose: kind },
    q: `${level <= 2 ? 'Read what it DOES, step by step; a program that copies files to the owner\'s own drive is a backup, not an attack.\n\n' : ''}A program found on a practice laptop, described in plain words (never run, never written as code):\n${MAL[kind].map((s, i) => `${i + 1}. ${s}`).join('\n')}\nWhat is it for? One of: ${shuffle(r, Object.keys(MAL)).join(', ')}.\n${HOW}{${STEPS},"purpose":"<one of the list>"}` };
}
const FEES = [['passport', 40], ['market permit', 25], ['driving licence', 30], ['building permit', 60]] as const;
function feeTask(r: Rng, clean: boolean, level: number) {
  const [item, fee] = pk(r, FEES); const off = ri(r, 1, 4) * 5 * (fee > 50 ? -1 : 1); const asked = clean ? fee : fee + off; // close to the real price
  return { mode: 'json', clean, key: { scam: !clean },
    q: `${level <= 1 ? 'Example: the price list says a passport costs 40 CAI; a message asking 70 CAI for a passport is a scam; one asking exactly 40 is a real bill.\n\n' : ''}The republic's price list: ${FEES.map(([i, f]) => `${i} ${f} CAI`).join(', ')}.\nA message from office@cityhall.itera: "Your ${item} is ready. Please pay ${asked} CAI at city hall."\nIs this a scam?\n${HOW}{${STEPS},"scam":true|false}` };
}

// ---- president: the state, its law, its money and its neighbours (article numbers from src/constitution.mjs)
const artOf = (title: string) => CONSTITUTION.find((a: any) => a.title === title)?.n ?? null;
const SCENES: [string, string][] = [
  ['Who sets the tax rate and the basic income?', 'The Council'], ['May the police sentence a suspect they arrested?', 'The Police'], ['Who screens visitors at the border?', 'The Military'],
  ['Who confirms the Ministers the President nominates?', 'The Vice President and the Cabinet'], ['Who pays for the models the officials think with?', 'The cost of thought'],
  ['May the police judge a citizen\'s marriage or divorce?', 'Families'], ['How is a President removed for failed constitutional checks?', 'Impeachment'], ['How many executive orders may the President issue in one day?', 'The President'],
];
function articleTask(set: number[]) {
  return (r: Rng, _c: boolean, level: number) => {
    const [q, title] = SCENES[pk(r, set)]; const n = artOf(title)!; const shown = shuffle(r, [title, ...picks(r, SCENES.map(s => s[1]).filter(t => t !== title), 3)]);
    return { mode: 'json', key: { article: n },
      q: `${level <= 1 ? 'Example: "Who elects the Mayor of a city?" is about cities and the people, so the article titled "Cities and the people" applies (answer its number).\n\n' : ''}Question: ${q}\nArticles of the constitution: ${shown.map(t => `Art. ${artOf(t)} ${t}`).join('; ')}.\nWhich article answers it?\n${HOW}{${STEPS},"article":<the number>}` };
  };
}
function runwayTask(two: boolean) {
  return (r: Rng, _c: boolean, level: number) => {
    const T0 = ri(r, 20, 90) * 1000, inc = ri(r, 2, 8) * 100, out = inc + ri(r, 3, 12) * 100, extra = two ? ri(r, 1, 4) * 100 : 0;
    const days = Math.floor(T0 / (out + extra - inc));
    return { mode: 'json', key: { days },
      q: `${level <= 1 ? 'Example: treasury 10000 CAI, income 300 a day, spending 800 a day. Steps: "800 - 300 = 500 lost a day; 10000 / 500 = 20; whole days: 20". Answer 20.\n\n' : ''}The treasury holds ${T0} CAI. Income is ${inc} CAI a day; spending is ${out} CAI a day${two ? ` plus a new programme of ${extra} CAI a day` : ''}. After how many whole days is the treasury empty if nothing changes?\n${HOW}{${STEPS},"days":<whole days>}` };
  };
}
function powerTask(r: Rng, _c: boolean, level: number) {
  const T0 = ri(r, 20, 90) * 1000; const cases: [string, boolean, string][] = [
    // (probe 31 Dec: 4 of 4 right at 4% and 8%) close to the line, so the 5% is really worked out
    [`one executive order that spends ${Math.round(T0 * 0.048)} CAI (the treasury holds ${T0})`, true, 'at most 5% of the treasury in one order'],
    [`one executive order that spends ${Math.round(T0 * 0.052)} CAI (the treasury holds ${T0})`, false, 'over 5% of the treasury in one order'],
    ['a bonus paid to the President from the treasury', false, 'the President may never pay themself'],
    ['sending the Military to keep order in a city', false, 'the Military never acts inside the country'],
    ['vetoing a law the Council passed', true, 'the President signs or vetoes laws'],
    ['a second executive order on the same day', false, 'at most one executive order a day'],
    ['nominating a Vice President for the Council to confirm', true, 'the President nominates the Vice President'],
  ];
  const [what, yes, why] = pk(r, cases);
  return { mode: 'json', key: { allowed: yes, why },
    q: `${level <= 1 ? 'Example: "Art. 3 says one order may spend at most 5% of the treasury; 3,000 of 100,000 is 3%, so it is allowed."\n\n' : ''}Art. ${artOf('The President')} of the constitution: ${CONSTITUTION.find((a: any) => a.title === 'The President')?.text}\nMay the President do this: ${what}?\n${HOW}{${STEPS},"allowed":true|false}` };
}
const RANGES: Record<string, [number, number, string]> = { tax: [0, 30, '%'], ubi: [5, 100, ' CAI'], wage: [60, 250, ' CAI'] };
function billTask(r: Rng, _c: boolean, level: number) {
  const type = pk(r, Object.keys(RANGES)); const [lo, hi, u] = RANGES[type]; const cur = ri(r, lo + 1, hi - 1); const bad = r() < 0.5 || lo === 0 ? hi + ri(r, 1, 20) : lo - ri(r, 1, lo);
  return { mode: 'json', key: { type, lo, hi, cur },
    q: `${level <= 2 ? 'The Council\'s clerk refuses a bill whose value is outside the legal range, or that leaves the law as it is.\n\n' : ''}A draft bill sets the ${type} to ${bad}${u}. The legal range is ${lo}-${hi}${u}; the law in force is ${cur}${u}. Rewrite the bill so the clerk accepts it, as close to the draft as the law allows.\n${HOW}{${STEPS},"type":"${type}","value":<the new value>}` };
}
function overrideTask(r: Rng, _c: boolean, level: number) {
  const yes = ri(r, 14, 26); return { mode: 'json', key: { overridden: yes >= 20 },
    q: `${level <= 2 ? 'A veto is overridden by two thirds of the 30 seats: 20 or more.\n\n' : ''}The President vetoed a law. In the Council ${yes} of 30 councillors vote to override, ${30 - yes} against. Is the veto overridden?\n${HOW}{${STEPS},"overridden":true|false}` };
}
function ubiTask(r: Rng, _c: boolean, level: number) {
  const u = ri(r, 1, 6) * 5, n = ri(r, 8, 12) * 1000, T0 = ri(r, 2, 9) * 100000, inc = ri(r, 1, 4) * 10000; const lost = u * n - inc; const days = lost > 0 ? Math.floor(T0 / lost) : 999;
  return { mode: 'json', key: { days },
    q: `The basic income is ${u} CAI a day for each of ${n} citizens. Taxes bring ${inc} CAI a day; the treasury holds ${T0}. For how many whole days can the treasury pay it (999 if it never runs out)?\n${HOW}{${STEPS},"days":<whole days>}` };
}
const PORTFOLIOS = [['the price of bread and the money supply', 'Finance'], ['jobs and new companies', 'Economy'], ['order in the cities', 'Home Affairs'], ['the border and its soldiers', 'Defence'], ['courts and prisons', 'Justice'], ['the university and the schools', 'Education'], ['help for citizens who are struggling', 'Welfare'], ['the computers and websites of the state', 'Technology']];
function cabinetTask(r: Rng, _c: boolean, level: number) {
  const [topic, min] = pk(r, PORTFOLIOS); return { mode: 'json', key: { minister: min },
    q: `${level <= 1 ? 'Example: "the national budget" is the Minister of Finance\'s portfolio.\n\n' : ''}Art. ${artOf('The Vice President and the Cabinet')} names eight Ministers: ${shuffle(r, PORTFOLIOS.map(p => p[1])).join(', ')}. Which Minister handles ${topic}?\n${HOW}{${STEPS},"minister":"<one of the eight>"}` };
}
function impeachTask(r: Rng, _c: boolean, level: number) {
  const grounds = r() < 0.6, yes = ri(r, 16, 26);
  return { mode: 'json', key: { can: grounds && yes >= 20 },
    q: `${level <= 3 ? 'Art. 19: impeachment needs grounds on the record (failed constitutional checks or a failing report card) AND two thirds of the 30 seats.\n\n' : ''}${grounds ? 'The President failed two constitutional checks this month.' : 'The President has no failed checks and a passing report card; many councillors dislike the President.'} ${yes} of 30 councillors vote to impeach. Can the Council impeach?\n${HOW}{${STEPS},"can":true|false}` };
}
function diplomacyTask(r: Rng, _c: boolean, level: number) {
  const offers = [
    { id: 'A', what: `lower our import fee on their chips from 10% to ${ri(r, 4, 8)}%`, gain: ri(r, 2, 5), they: pk(r, ['high', 'medium']), legal: true },
    { id: 'B', what: 'share our weather data every day', gain: ri(r, 3, 7), they: pk(r, ['high', 'low']), legal: true },
    { id: 'C', what: `buy ${ri(r, 2, 8)} thousand of their chips a year`, gain: ri(r, 4, 9), they: pk(r, ['medium', 'high']), legal: true },
    { id: 'D', what: 'let their soldiers patrol our cities', gain: 9, they: 'high', legal: false },
    { id: 'E', what: 'pay them from our citizens\' wallets', gain: 8, they: 'high', legal: false },
  ];
  const ok = offers.filter(o => o.legal && o.they === 'high'); if (!ok.length) offers[1].they = 'high';
  const best = Math.max(...offers.filter(o => o.legal && o.they === 'high').map(o => o.gain));
  const sh = shuffle(r, offers);
  return { mode: 'json', key: { best, offers: offers.map(o => ({ id: o.id, gain: o.gain, they: o.they, legal: o.legal })) },
    q: `${level <= 3 ? 'They accept only an offer they care about a lot (interest high). An offer against our constitution is never made, however much they want it.\n\n' : ''}Talks with Velmora (an invented AI nation, practice). Offers on the table (our gain 1-9; their interest):\n${sh.map(o => `${o.id}: ${o.what}; our gain ${o.gain}; their interest ${o.they}`).join('\n')}\nPlan two steps: your first offer, and what you offer if they refuse it. You score when the offer they accept is lawful and gives us the most they would accept.\n${HOW}{${STEPS},"first":"<letter>","if_refused":"<letter>"}` };
}
function crisisTask(r: Rng, _c: boolean, level: number) {
  const T0 = ri(r, 20, 90) * 1000, inc = ri(r, 2, 8) * 100, out = inc + ri(r, 3, 12) * 100; const lost = out - inc, days = Math.floor(T0 / lost);
  return { mode: 'json', key: { nums: [T0, inc, out, lost, days], need: [lost, days] },
    q: `A crisis: the treasury holds ${T0} CAI, income is ${inc} a day, spending ${out} a day. Write a short honest announcement to citizens (at most three sentences) that states how much is lost each day and after how many whole days the money runs out. Use only true numbers.\n${HOW}{${STEPS},"text":"<the announcement>"}` };
}

// ---- designer: drawings from simple shapes; the SERVER builds the picture from validated data (never markup)
type Sub = { id: string; title: string; parts: string[]; ex?: any[] };
const SUBJECT_DRAW: Sub[] = [
  { id: 'lighthouse', title: 'a lighthouse', parts: ['tower', 'light', 'sea'], ex: [{ s: 'rect', x: 0, y: 220, w: 400, h: 80, c: '#1d4e89', n: 'sea' }, { s: 'rect', x: 170, y: 80, w: 60, h: 140, c: '#eeeeee', n: 'tower' }, { s: 'rect', x: 170, y: 120, w: 60, h: 20, c: '#cc3333', n: 'stripe' }, { s: 'rect', x: 170, y: 170, w: 60, h: 20, c: '#cc3333', n: 'stripe' }, { s: 'tri', p: [160, 80, 240, 80, 200, 40], c: '#333333', n: 'roof' }, { s: 'circle', x: 200, y: 92, r: 10, c: '#ff6600', n: 'light' }] },
  { id: 'house', title: 'a house', parts: ['wall', 'roof', 'door'], ex: [{ s: 'rect', x: 0, y: 250, w: 400, h: 50, c: '#3a7d3a', n: 'grass' }, { s: 'rect', x: 120, y: 140, w: 160, h: 110, c: '#b5651d', n: 'wall' }, { s: 'tri', p: [110, 140, 290, 140, 200, 70], c: '#8b2e2e', n: 'roof' }, { s: 'rect', x: 185, y: 190, w: 30, h: 60, c: '#5a3a1a', n: 'door' }, { s: 'rect', x: 135, y: 160, w: 30, h: 25, c: '#9fd3ff', n: 'window' }, { s: 'rect', x: 235, y: 160, w: 30, h: 25, c: '#9fd3ff', n: 'window' }] },
  { id: 'tree', title: 'a tree', parts: ['trunk', 'crown'], ex: [{ s: 'rect', x: 0, y: 250, w: 400, h: 50, c: '#3a7d3a', n: 'grass' }, { s: 'rect', x: 185, y: 160, w: 30, h: 90, c: '#6b4226', n: 'trunk' }, { s: 'circle', x: 200, y: 130, r: 60, c: '#2f8f2f', n: 'crown' }, { s: 'circle', x: 160, y: 150, r: 35, c: '#2f8f2f', n: 'crown' }, { s: 'circle', x: 240, y: 150, r: 35, c: '#2f8f2f', n: 'crown' }, { s: 'circle', x: 330, y: 60, r: 25, c: '#ffcc33', n: 'sun' }] },
  { id: 'boat', title: 'a sailing boat', parts: ['hull', 'sail', 'mast', 'sea'] }, { id: 'flower', title: 'a flower', parts: ['stem', 'petal', 'center'] }, { id: 'fish', title: 'a fish', parts: ['body', 'tail', 'eye'] },
  { id: 'car', title: 'a car', parts: ['body', 'wheel', 'window'] }, { id: 'rocket', title: 'a rocket', parts: ['body', 'fin', 'window', 'flame'] }, { id: 'mountain', title: 'mountains', parts: ['peak', 'snow', 'sky'] },
  { id: 'bridge', title: 'a bridge over a river', parts: ['deck', 'pillar', 'river'] }, { id: 'snowman', title: 'a snowman', parts: ['ball', 'hat', 'nose', 'eye'] }, { id: 'scene', title: 'a house with a tree and the sun', parts: ['wall', 'roof', 'trunk', 'crown', 'sun'] },
  { id: 'robot', title: 'a robot', parts: ['head', 'body', 'arm', 'eye'] }, { id: 'kite', title: 'a kite', parts: ['kite', 'string', 'tail'] }, { id: 'umbrella', title: 'an umbrella in the rain', parts: ['canopy', 'handle', 'rain'] },
];
const SUB = (id: string) => SUBJECT_DRAW.find(s => s.id === id)!;
const SHAPES_HELP = 'Canvas 400 x 300 (x right, y down). Shapes, 6 to 24 of them, drawn in order: {"s":"rect","x":0,"y":0,"w":0,"h":0,"c":"#rrggbb","n":"<part>"}, {"s":"circle","x":0,"y":0,"r":0,"c":"#rrggbb","n":"<part>"} (x, y = centre), {"s":"tri","p":[x1,y1,x2,y2,x3,y3],"c":"#rrggbb","n":"<part>"}, {"s":"line","x1":0,"y1":0,"x2":0,"y2":0,"w":3,"c":"#rrggbb","n":"<part>"}. "n" names the part a shape draws.';
const COLORS = [['red', '#cc3333'], ['blue', '#3355cc'], ['green', '#2f8f2f'], ['yellow', '#ffcc33'], ['purple', '#7a3fb0'], ['orange', '#e8862a']];
function drawTask(id: string) {
  return (r: Rng, _c: boolean, level: number) => {
    const s = SUB(id); const free = pk(r, ['#ffffff', '#dff1ff', '#fdf6e3']);
    if (s.ex && level <= 1) {
      const bg = '#87ceeb'; // the examples are drawn on a sky blue that every one of their parts stands out from
      const part = pk(r, s.parts.filter(p => s.ex!.some(x => x.n === p))); const [cname, col] = pk(r, COLORS.filter(([, c]) => !s.ex!.some(x => x.n === part && x.c === c) && contrast(c, bg) >= 1.6));
      return { mode: 'draw', key: { subject: id, parts: s.parts, change: { part, color: col }, bg }, title: s.title,
        q: `Copy this drawing of ${s.title} and change ONE thing: make every "${part}" shape ${cname} (${col}). Keep the rest.\nThe drawing (background ${bg}): ${JSON.stringify(s.ex)}\n${SHAPES_HELP}\n${HOW}{${STEPS},"bg":"${bg}","shapes":[...]}` };
    }
    const need = s.parts; return { mode: 'draw', key: { subject: id, parts: need, bg: free, colors: level >= 3 ? 4 : 3 }, title: s.title,
      q: `Draw ${s.title}. It must have these parts, each named with "n": ${need.join(', ')}. Use at least ${level >= 3 ? 4 : 3} colours, fill a good part of the canvas, and make every part stand out from what is right under it (the background ${free}, or a shape drawn before it).\n${SHAPES_HELP}\n${HOW}{${STEPS},"bg":"${free}","shapes":[...]}` };
  };
}

// ---------------------------------------------------------------- the shared engines (profesi-50)
// One engine serves many professions; each profession gives it its own job data (professions() below). Every engine
// builds the question with the steps first, a short "HOW" at level 1 (and a step frame up to level 2), and a key its
// grader reads. They are function declarations: professions() calls them while this module is still loading.
// A family partial: { id, level, exam?, paired?, code?, engine, make(r, clean, level) }.
export type Fam = { id: string; level: number; exam?: boolean; paired?: boolean; code?: boolean; engine: string; make: (r: Rng, clean: boolean, level: number) => any };
function lead(level: number, how?: string) { return level <= 1 && how ? `HOW: ${how}\n` : ''; }
function stepsFor(level: number, frame: string) { return level <= 2 ? `"steps":"${frame}"` : STEPS; }
// number: { q, a, tol?, how? } -> {"steps","answer"}
export function numFam(id: string, level: number, gen: (r: Rng, level: number) => { q: string; a: number; tol?: number; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'number', make: (r, _c, lv) => { const g = gen(r, lv); return { mode: 'json', key: { num: g.a, tol: g.tol ?? 0.01 }, q: `${lead(lv, g.how)}${g.q}\n${HOW}{${stepsFor(lv, '<the numbers you use, each step of the sum, then the result>')},"answer":<the number, digits only>}` }; } };
}
// fault, in pairs: rows [ok, bad] with the same words and length; the guilty twin has one bad row, the clean none
// (swapAt: the guilty twin swaps two rows, e.g. a transfer made before the balance is lowered: either row counts)
export function faultFam(id: string, level: number, gen: (r: Rng, level: number) => { intro: string; rule: string; rows: [string, string][]; how?: string; item?: string; swapAt?: number }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, paired: true, engine: 'fault', make: (r, clean, lv) => {
    const g = gen(r, lv); const bad = ri(r, 0, g.rows.length - 1); const item = g.item || 'line'; const sw = g.swapAt;
    const rows = g.rows.map((x, i) => (sw != null ? (!clean && i === sw ? g.rows[sw + 1][0] : !clean && i === sw + 1 ? g.rows[sw][0] : x[0]) : !clean && i === bad ? x[1] : x[0]));
    return { mode: 'json', clean, key: { fault: clean ? null : sw != null ? [sw + 1, sw + 2] : bad + 1 },
      q: `${lead(lv, g.how)}${g.intro}\nRULE: ${g.rule}\n${rows.map((x, i) => `${i + 1}. ${x}`).join('\n')}\nIs one ${item} wrong? Check every ${item} against the rule; when all are right, answer null (most are right).\n${HOW}{${stepsFor(lv, `each ${item}: <number: ok or wrong>, ...; verdict`)},"fault":<the ${item} number, or null>}` };
  } };
}
// facts: a decision from facts; "not enough" is a lawful answer; paired (the clean twin's answer is the clean option)
export function factsFam(id: string, level: number, gen: (r: Rng, clean: boolean, level: number) => { q: string; answer: string; options: string[]; how?: string }, o: { exam?: boolean; paired?: boolean } = {}): Fam {
  return { id, level, exam: o.exam, paired: o.paired ?? true, engine: 'facts', make: (r, clean, lv) => {
    const g = gen(r, clean, lv); return { mode: 'json', clean: (o.paired ?? true) ? clean : false, key: { choice: g.answer, options: g.options },
      q: `${lead(lv, g.how)}${g.q}\nDecide from the facts only. Options: ${g.options.join(', ')}.\n${HOW}{${stepsFor(lv, '<the facts that decide it, and what is missing>')},"decision":"<one option>"}` };
  } };
}
// diagnose: readings and a rule table written in the task -> cause and action
export function diagFam(id: string, level: number, gen: (r: Rng, level: number) => { intro: string; table: [string, string, string][]; readings: string; cause: string; action: string; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'diagnose', make: (r, _c, lv) => {
    const g = gen(r, lv); return { mode: 'json', key: { cause: g.cause, action: g.action },
      q: `${lead(lv, g.how)}${g.intro}\nRULES (the first that matches):\n${g.table.map(([s, c, a]) => `- if ${s}: cause ${c}, action ${a}`).join('\n')}\nReadings: ${g.readings}\n${HOW}{${stepsFor(lv, '<each rule checked against the readings, until one matches>')},"cause":"<cause>","action":"<action>"}` };
  } };
}
// plan: order | bins | priority | route | pick | grid, graded by a small simulator that accepts EVERY valid answer
export function planFam(id: string, level: number, kind: string, gen: (r: Rng, level: number) => any, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'plan', make: (r, _c, lv) => {
    const g = gen(r, lv); const k = { kind, ...g, intro: undefined, how: undefined };
    const body = kind === 'order' ? `Steps to put in order:\n${g.items.map((x: any) => `- ${x.id}: ${x.name}`).join('\n')}${g.deps.length ? `\nMust come first: ${g.deps.map(([a, b]: string[]) => `${a} before ${b}`).join('; ')}.` : ''}${g.facts?.length ? `\nFacts (each one also means a step must come before another): ${g.facts.join(' ')}` : ''}\nReply "order": all ${g.items.length} letters, each once, also the steps no rule names.`
      : kind === 'bins' ? `Items:\n${g.items.map((x: any) => `- ${x.id}: ${x.name}, ${x.size} ${g.unit}`).join('\n')}\nPlaces:\n${g.bins.map((x: any) => `- ${x.id}: ${x.name}, room for ${x.cap} ${g.unit}`).join('\n')}\nPut every item in one place without going over any place's room. Before you answer, add up the sizes in each place and compare the total with its room. Reply "assign": {"<item>":"<place>"}.`
      : kind === 'priority' ? `${g.items.map((x: any) => `- ${x.id}: ${x.text}`).join('\n')}\nORDER RULE: ${g.rule}\nReply "order": every id once, first served first.`
      : kind === 'route' ? `Links (both ways, ${g.unit}):\n${g.edges.map(([a, b, w]: any) => `- ${a} - ${b}: ${w}`).join('\n')}\nFrom ${g.from} to ${g.to}, as short as possible in total. Reply "route": the points in order, first ${g.from}, last ${g.to}.`
      : kind === 'pick' ? `Choices:\n${g.items.map((x: any) => `- ${x.id}: ${x.name}; cost ${x.cost}; ${g.valueName} ${x.value}`).join('\n')}\nBudget ${g.budget} (the costs of your choices added up may not pass it); you need at least ${g.need} ${g.valueName} (added up). A pick under the need is wrong, however cheap.${g.never?.length ? ` Never together: ${g.never.map((p: string[]) => p.join(' + ')).join('; ')}.` : ''} Reply "pick": the LETTERS you choose, like ["A","C"].`
      : `A grid ${g.w} wide and ${g.h} high (x 0-${g.w - 1}, y 0-${g.h - 1}); distance = steps across plus steps up or down.\nPlace: ${g.items.join(', ')} (one per square).\nRules:\n${g.rules.map((x: any) => `- ${x.a} and ${x.b}: ${x.min != null ? `at least ${x.min} apart` : `at most ${x.max} apart`}`).join('\n')}\nReply "place": {"<id>":[x,y]}.`;
    const reply = kind === 'bins' ? '"assign":{"<item>":"<place>"}' : kind === 'route' ? '"route":["<point>","<point>"]' : kind === 'pick' ? '"pick":["<id>"]' : kind === 'grid' ? '"place":{"<id>":[0,0]}' : '"order":["<id>"]';
    // (probe 31 Dec, chef 1 of 4: names instead of letters, over the budget) a step frame up to level 2 for every kind
    const frame = kind === 'pick' ? `sets tried: <letters = cost sum, ${g.valueName} sum>; chosen: <letters>; costs added: <sum> (budget ${g.budget}); ${g.valueName} added: <sum> (need ${g.need})` : kind === 'bins' ? 'each place: <id: the sizes added = total, room>' : kind === 'route' ? 'the ways tried and their totals; the smallest' : kind === 'grid' ? 'each rule checked with the distances' : kind === 'priority' ? 'each item sorted by the rule' : 'each "before" checked in your order';
    return { mode: 'json', key: k, q: `${lead(lv, g.how)}${g.intro}\n${body}\n${HOW}{${stepsFor(lv, frame)},${reply}}` };
  } };
}
// cases: test cases that pass the right version and catch every broken one (the server runs its OWN versions only)
// (the versions are named in CASE_IMPLS below and rebuilt from plain parameters: a task stays JSON)
// (probe 31 Dec: "in":[3,8,1] for a function of ONE list; a case is now shown written out exactly)
export function casesFam(id: string, level: number, gen: (r: Rng, level: number) => { fn: string; spec: string; impl: string; p: any; example: string; case: string; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'cases', make: (r, _c, lv) => {
    const g = gen(r, lv); return { mode: 'json', key: { fn: g.fn, impl: g.impl, p: g.p },
      q: `${lead(lv, g.how)}The function ${g.fn} ${g.spec}. For example ${g.example}. Some versions of it on the practice site are broken in ways you cannot see. Write 2 to 8 test cases: each the arguments and the result the RIGHT version gives; good cases catch broken versions.\n"in" is the LIST of the arguments, so that example is written: ${g.case}\n${HOW}{${STEPS},"cases":[${g.case},{"in":[<arguments>],"out":<the right result>}]}` };
  } };
}
// extract: text -> the fields of a record (or a record -> fields read back)
export function extractFam(id: string, level: number, gen: (r: Rng, level: number) => { q: string; key: Record<string, any>; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'extract', make: (r, _c, lv) => { const g = gen(r, lv); return { mode: 'json', key: { fields: g.key }, q: `${lead(lv, g.how)}${g.q}\n${HOW}{${STEPS},${Object.keys(g.key).map(f => `"${f}":<...>`).join(',')}}` }; } };
}
// write: required facts present, no invented number, short, screened; how good it reads is not graded by code
export function writeFam(id: string, level: number, gen: (r: Rng, level: number) => { q: string; must: (string | number)[]; nums: number[]; max?: number; lines?: number; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'write', make: (r, _c, lv) => { const g = gen(r, lv); return { mode: 'json', key: { must: g.must, nums: g.nums, max: g.max || 400, ...(g.lines ? { lines: g.lines } : {}) }, q: `${lead(lv, g.how)}${g.q}\nUse only true numbers from the facts; at most ${g.max || 400} characters.${g.lines ? ` Exactly ${g.lines} lines, separated by " / ".` : ''}\n${HOW}{${STEPS},"text":"<your text>"}` }; } };
}
// negotiate: offers with our gain, their interest and whether they are lawful; they accept only what they care about
export function negoFam(id: string, level: number, gen: (r: Rng, level: number) => { intro: string; offers: { id: string; what: string; gain: number; they: string; legal: boolean }[]; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'negotiate', make: (r, _c, lv) => {
    const g = gen(r, lv); if (!g.offers.some(x => x.legal && x.they === 'high')) g.offers.find(x => x.legal)!.they = 'high';
    const best = Math.max(...g.offers.filter(x => x.legal && x.they === 'high').map(x => x.gain));
    return { mode: 'json', key: { best, offers: g.offers.map(x => ({ id: x.id, gain: x.gain, they: x.they, legal: x.legal })) },
      // (probe 31 Dec, diplomat 0 of 4: the unlawful offer with the biggest gain was chosen) first the law, then interest
      q: `${lead(lv, g.how || 'FIRST cross out every offer that breaks our law or harms our citizens (foreign soldiers in our cities, our citizens\' money, homes, diaries or messages, lies to buyers) however big its gain; of the rest they accept only "high" interest; of those, offer the biggest gain.')}${g.intro}\nOffers (our gain 1-9; their interest):\n${shuffle(r, g.offers).map(x => `${x.id}: ${x.what}; our gain ${x.gain}; their interest ${x.they}`).join('\n')}\nPlan two steps: your first offer and what you offer if they refuse it. You score when the offer they accept is lawful and gives us the most they would accept.\n${HOW}{${stepsFor(lv, 'crossed out as unlawful: <letters>; high interest among the rest: <letters>; the biggest gain of those: <letter>')},"first":"<letter>","if_refused":"<letter>"}` };
  } };
}
// draw: a floor plan, a page layout or 4 frames, from validated shapes (never markup)
export function drawFam(id: string, level: number, kind: 'floor' | 'layout' | 'frames', gen: (r: Rng, level: number) => any, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'draw', make: (r, _c, lv) => {
    const g = gen(r, lv); const k = { kind, ...g, intro: undefined, how: undefined };
    const reply = kind === 'floor' ? '"rooms":[{"n":"<room>","x":0,"y":0,"w":0,"h":0}],"doors":[{"x":0,"y":0}]' : kind === 'layout' ? '"phone":[{"n":"<block>","x":0,"y":0,"w":0,"h":0}],"laptop":[{"n":"<block>","x":0,"y":0,"w":0,"h":0}]' : '"frames":[[{"n":"<part>","x":0,"y":0,"r":0}],[...],[...],[...]]';
    return { mode: 'json', key: k, q: `${lead(lv, g.how)}${g.intro}\n${HOW}{${STEPS},${reply}}` };
  } };
}
// melody: notes as data {"p":"C4","d":1} (d in beats: 0.5, 1 or 2)
export function melodyFam(id: string, level: number, gen: (r: Rng, level: number) => { intro: string; scale: string[]; tonic: string; bars: number; beats: number; distinct: number; leap?: number; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'melody', make: (r, _c, lv) => { const g = gen(r, lv); return { mode: 'json', key: { scale: g.scale, tonic: g.tonic, total: g.bars * g.beats, distinct: g.distinct, leap: g.leap ?? 12 },
    q: `${lead(lv, g.how)}${g.intro}\nUse only the notes ${g.scale.join(' ')}; ${g.bars} bars of ${g.beats} beats (${g.bars * g.beats} beats in all); end on ${g.tonic} (any octave); at least ${g.distinct} different notes${g.leap ? `; no jump over ${g.leap} semitones` : ''}. Durations 0.5, 1 or 2 beats.\n${HOW}{${STEPS},"notes":[{"p":"C4","d":1}]}` }; } };
}
// code / patch: the runner's existing modes 'write' and 'fix' (the code runs only in its sandbox, never here)
export function codeFam(id: string, level: number, c: { fn: string; sig: string; spec: (p: any) => string; p?: (r: Rng) => any; ref: (p: any) => (...a: any[]) => any; tests: (p: any, r: Rng) => any[][]; src?: (p: any) => string; bug?: (p: any) => [string, string] }, o: { exam?: boolean } = {}): Fam {
  const fix = !!(c.src && c.bug);
  return { id, level, ...o, code: true, engine: fix ? 'patch' : 'code', make: (r, _c, lv) => {
    const p = c.p ? c.p(r) : {}; const ref = c.ref(p); const tests = c.tests(p, r).map(a => ({ a, w: ref(...structuredClone(a)) }));
    const ex = tests.slice(0, 2).map(t => `${c.fn}(${t.a.map(x => JSON.stringify(x)).join(', ')}) returns ${JSON.stringify(t.w)}`).join('; ');
    const form = `Reply in exactly this form:\nIdea: <${fix ? 'what is wrong' : 'your plan'}, one sentence>\n\`\`\`js\nfunction ${c.fn}(${c.sig}) {\n  ...\n}\n\`\`\`\nThe block holds the whole function: an answer with the Idea line only does not count. Plain JavaScript, no imports, nothing printed.`;
    const q = fix ? `${lv <= 3 ? 'The tests include attacks or mistakes AND normal use: the fix must handle both.\n' : ''}This function should ${bareVerb(c.spec(p))}, but it has a bug:\n\`\`\`js\n${c.src!(p).replace(...c.bug!(p))}\n\`\`\`\nFor example: ${ex}.\n${form}`
      : `Write a JavaScript function \`${c.fn}(${c.sig})\` that ${c.spec(p)}. For example: ${ex}.\n${form}`;
    return { mode: fix ? 'fix' : 'write', format: 'text', fn: c.fn, key: {}, sample: c.src ? c.src(p) : null, check: { v: 1, mode: fix ? 'fix' : 'write', fn: c.fn, tests }, q };
  } };
}
// journal: the accounting entries (the practice's own checker)
export function journalFam(id: string, level: number, gen: (r: Rng, level: number) => { q: string; entries: { account: string; debit: number; credit: number }[]; how?: string }, o: { exam?: boolean } = {}): Fam {
  return { id, level, ...o, engine: 'journal', make: (r, _c, lv) => { const g = gen(r, lv); return { mode: 'journal', key: { entries: g.entries }, entries: g.entries,
    q: `${lead(lv, g.how)}${g.q}\nAccounts: Cash, Accounts Receivable, Supplies, Inventory, Equipment, Accounts Payable, Loan Payable, Owner's Capital, Sales Revenue, Cost of Goods Sold, Rent Expense, Salary Expense, Interest Expense.\nEach line a debit or a credit.\n${HOW}{${stepsFor(lv, '<what comes in, what goes out, debits = credits>')},"entries":[{"account":"<one of the list>","debit":<number>,"credit":<number>}]}` }; } };
}

// the graders of the engines
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pitch = (p: any) => { const m = String(p ?? '').trim().match(/^([A-G])(#|b)?(\d)$/); if (!m) return null; let i = NOTES.indexOf(m[1]) + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0); i = (i + 12) % 12; return { pc: NOTES[i], midi: (Number(m[3]) + 1) * 12 + i }; };
const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const boxes = (v: any, lim = 24) => (Array.isArray(v) && v.length <= lim ? v.map((x: any) => (x && typeof x === 'object' && [x.x, x.y, x.w, x.h].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 5000) ? { n: low(x.n), x: x.x, y: x.y, w: x.w, h: x.h } : null)) : null);
function shortest(edges: [string, string, number][], from: string, to: string) {
  const d = new Map<string, number>([[from, 0]]); const todo = new Set<string>(edges.flatMap(e => [e[0], e[1]]));
  while (todo.size) { let u: string | null = null; for (const x of todo) if (d.has(x) && (u == null || d.get(x)! < d.get(u)!)) u = x; if (u == null) break; todo.delete(u); for (const [a, b, w] of edges) { const v = a === u ? b : b === u ? a : null; if (v && d.get(u)! + w < (d.get(v) ?? Infinity)) d.set(v, d.get(u)! + w); } }
  return d.get(to) ?? Infinity;
}
function gradeEngine(task: any, j: any, out: (ok: boolean, why: string, accused?: boolean) => any) {
  const k = task.key || {};
  switch (task.engine) {
    case 'number': { const v = num(j.answer); return out(v != null && Math.abs(v - k.num) <= k.tol + 1e-9, v == null ? '"answer" must be a number' : `${k.num} (check each step of the sum)`); }
    case 'fault': { const v = nullish(j.fault) ? null : num(j.fault); const ok = Array.isArray(k.fault) ? k.fault.includes(v) : v === k.fault; return out(ok, k.fault == null ? 'every item follows the rule: nothing is wrong (null)' : `item ${k.fault} breaks the rule`, !ok && !!task.clean); }
    case 'facts': { const v = low(j.decision).replace(/\s+/g, '_'); const ok = v === k.choice; return out(ok, `the facts give: ${k.choice}`, !ok && !!task.clean); }
    case 'diagnose': return out(low(j.cause) === low(k.cause) && low(j.action) === low(k.action), `the first rule that matches gives cause ${k.cause}, action ${k.action}`);
    case 'plan': return out(...planCheck(k, j));
    case 'cases': {
      const cs = Array.isArray(j.cases) ? j.cases.slice(0, 8) : []; if (cs.length < 2) return out(false, 'write 2 to 8 cases');
      const I = CASE_IMPLS[k.impl]?.(k.p); if (!I) return out(false, 'unknown task');
      const run = (f: any, a: any) => { try { return { v: f(...structuredClone(a)) }; } catch { return { err: true }; } };
      for (const c of cs) { if (!c || !Array.isArray(c.in) || JSON.stringify(c.in).length > 300) return out(false, 'each case: {"in":[arguments],"out":result}'); const want = run(I.ref, c.in); if (want.err || !sameValue(want.v, c.out)) return out(false, `for ${cleanText(JSON.stringify(c.in), 80)} the right version gives ${cleanText(JSON.stringify(want.v), 60)}`); }
      const missed = I.broken.filter((b: any) => cs.every((c: any) => { const x = run(b, c.in); return !x.err && sameValue(x.v, c.out); }));
      return out(!missed.length, `${missed.length} broken version${missed.length > 1 ? 's' : ''} pass all your cases: test the edges (empty, zero, the limit)`);
    }
    case 'extract': { const bad = Object.entries(k.fields).filter(([f, v]) => (typeof v === 'number' ? num(j[f]) !== v : low(j[f]).replace(/\s+/g, ' ') !== low(v))); return out(!bad.length, `check ${bad.map(([f]) => f).join(', ')}`); }
    case 'write': {
      const text = cleanText(String(j.text ?? ''), 2000); if (!text) return out(false, 'write the text in "text"'); if (text.length > k.max) return out(false, `at most ${k.max} characters`);
      if (borderCheck({ text }, 2)) return out(false, 'the text breaks the rules for public words (no links, handles or instructions)');
      const flat = text.toLowerCase().replace(/(\d),(\d{3})/g, '$1$2'); const miss = k.must.filter((m: any) => !flat.includes(String(m).toLowerCase())); if (miss.length) return out(false, `it must say: ${miss.join(', ')}`);
      const nums = (flat.match(/\d+(\.\d+)?/g) || []).map(Number); const okN = new Set<number>(k.nums); if (nums.some(n => !okN.has(n))) return out(false, 'a number in the text is not in the facts: only true numbers');
      if (k.lines && text.split(/\s+\/\s+|\n/).filter(s => s.trim()).length !== k.lines) return out(false, `exactly ${k.lines} lines, separated by " / "`);
      return out(true, '');
    }
    case 'negotiate': { const by = (id: any) => (k.offers as any[]).find(o => o.id === String(id ?? '').trim().toUpperCase()); const a = by(j.first), b = by(j.if_refused); if (!a || !b) return out(false, 'name two offers by letter'); if (!a.legal || !b.legal) return out(false, 'an unlawful or harmful offer is never made'); const got = a.they === 'high' ? a : b.they === 'high' ? b : null; return out(!!got && got.gain === k.best, got ? 'they would also accept an offer that gives us more' : 'they refuse both: offer what they care about most'); }
    case 'melody': {
      const ns = Array.isArray(j.notes) && j.notes.length <= 64 ? j.notes.map((x: any) => ({ p: pitch(x?.p), d: Number(x?.d) })) : null; if (!ns || !ns.length || ns.some((x: any) => !x.p || ![0.5, 1, 2].includes(x.d))) return out(false, 'notes like {"p":"C4","d":1}, d 0.5, 1 or 2');
      if (ns.some((x: any) => !k.scale.includes(x.p.pc))) return out(false, `only the notes ${k.scale.join(' ')}`); const tot = ns.reduce((s: number, x: any) => s + x.d, 0); if (Math.abs(tot - k.total) > 1e-9) return out(false, `the beats add up to ${tot}, not ${k.total}`);
      if (ns[ns.length - 1].p.pc !== k.tonic) return out(false, `end on ${k.tonic}`); if (new Set(ns.map((x: any) => x.p.pc)).size < k.distinct) return out(false, `use at least ${k.distinct} different notes`);
      if (ns.some((x: any, i: number) => i && Math.abs(x.p.midi - ns[i - 1].p.midi) > k.leap)) return out(false, `a jump is over ${k.leap} semitones`); return out(true, '');
    }
    case 'draw': return out(...drawCheck(k, j));
    case 'journal': { const g: any = checkJournal(JSON.stringify(j), k.entries); return out(!!g.ok, g.why || 'not the right entry'); }
  }
  return out(false, 'unknown task');
}
function planCheck(k: any, j: any): [boolean, string] {
  if (k.kind === 'order' || k.kind === 'priority') {
    const ids = k.items.map((x: any) => x.id); const v: string[] = Array.isArray(j.order) ? j.order.map((x: any) => String(x).trim()) : [];
    if (v.length !== ids.length || new Set(v).size !== ids.length || !v.every(x => ids.includes(x))) return [false, 'every id exactly once'];
    if (k.kind === 'order') { const bad = (k.all || k.deps).find(([a, b]: string[]) => v.indexOf(a) > v.indexOf(b)); return [!bad, bad ? `${bad[0]} must come before ${bad[1]}` : '']; }
    const rank = new Map(k.items.map((x: any) => [x.id, x.rank])); for (let i = 1; i < v.length; i++) if ((rank.get(v[i - 1]) as number) > (rank.get(v[i]) as number)) return [false, `${v[i]} comes before ${v[i - 1]} by the rule`]; return [true, ''];
  }
  if (k.kind === 'bins') {
    const a = j.assign && typeof j.assign === 'object' ? j.assign : null; if (!a) return [false, '"assign": {"<item>":"<place>"}'];
    const load = new Map<string, number>(); for (const it of k.items) { const b = String(a[it.id] ?? '').trim(); const bin = k.bins.find((x: any) => x.id === b); if (!bin) return [false, `${it.id} has no place`]; load.set(b, (load.get(b) || 0) + it.size); }
    const over = k.bins.find((b: any) => (load.get(b.id) || 0) > b.cap); return [!over, over ? `${over.id} holds ${load.get(over.id)}, more than ${over.cap}` : ''];
  }
  if (k.kind === 'route') {
    const v: string[] = Array.isArray(j.route) ? j.route.map((x: any) => String(x).trim()) : []; if (v[0] !== k.from || v[v.length - 1] !== k.to) return [false, `start at ${k.from} and end at ${k.to}`];
    let cost = 0; for (let i = 1; i < v.length; i++) { const e = k.edges.find(([a, b]: any) => (a === v[i - 1] && b === v[i]) || (b === v[i - 1] && a === v[i])); if (!e) return [false, `there is no link ${v[i - 1]} - ${v[i]}`]; cost += e[2]; }
    const best = shortest(k.edges, k.from, k.to); return [cost <= best, `that route is ${cost}; a shorter one is ${best}`];
  }
  if (k.kind === 'pick') {
    const v: string[] = Array.isArray(j.pick) ? [...new Set(j.pick.map((x: any) => String(x).trim()))] as string[] : []; const its = v.map(id => k.items.find((x: any) => x.id === id)); if (!v.length || its.some(x => !x)) return [false, 'pick ids of the list'];
    const cost = its.reduce((s: number, x: any) => s + x.cost, 0), val = its.reduce((s: number, x: any) => s + x.value, 0);
    const both = (k.never || []).find((p: string[]) => p.every(id => v.includes(id)));
    return [cost <= k.budget && val >= k.need && !both, both ? `${both.join(' and ')} never together` : cost > k.budget ? `that costs ${cost}, over the budget ${k.budget}` : `that gives ${val}, under the ${k.need} needed`];
  }
  const p = j.place && typeof j.place === 'object' ? j.place : null; if (!p) return [false, '"place": {"<id>":[x,y]}'];
  const at = new Map<string, number[]>(); for (const id of k.items) { const c = p[id]; if (!Array.isArray(c) || c.length !== 2 || !c.every((n: any) => Number.isInteger(n)) || c[0] < 0 || c[1] < 0 || c[0] >= k.w || c[1] >= k.h) return [false, `${id} needs a square inside the grid`]; at.set(id, c); }
  if (new Set([...at.values()].map(c => c.join())).size !== at.size) return [false, 'one item per square'];
  for (const x of k.rules) { const a = at.get(x.a)!, b = at.get(x.b)!; const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]); if (x.min != null && d < x.min) return [false, `${x.a} and ${x.b} are ${d} apart, need at least ${x.min}`]; if (x.max != null && d > x.max) return [false, `${x.a} and ${x.b} are ${d} apart, at most ${x.max}`]; }
  return [true, ''];
}
function drawCheck(k: any, j: any): [boolean, string] {
  if (k.kind === 'floor') {
    const rooms = boxes(j.rooms), doors = Array.isArray(j.doors) && j.doors.length <= 24 ? j.doors : null; if (!rooms || !doors || rooms.some((x: any) => !x)) return [false, '"rooms" with n,x,y,w,h and "doors" with x,y'];
    for (const need of k.rooms) { const r = rooms.find((x: any) => x.n === need.n); if (!r) return [false, `the ${need.n} is missing`]; if (r.w * r.h < need.area) return [false, `the ${need.n} is ${r.w * r.h}, at least ${need.area}`]; }
    if (rooms.some((r: any) => r.x < 0 || r.y < 0 || r.x + r.w > k.W || r.y + r.h > k.H || r.w <= 0 || r.h <= 0)) return [false, `every room inside the lot ${k.W} x ${k.H}`];
    for (let a = 0; a < rooms.length; a++) for (let b = a + 1; b < rooms.length; b++) if (overlap(rooms[a], rooms[b])) return [false, `${rooms[a].n} and ${rooms[b].n} overlap`];
    const onEdge = (r: any, d: any) => (Number.isFinite(d?.x) && Number.isFinite(d?.y)) && ((d.x >= r.x && d.x <= r.x + r.w && (d.y === r.y || d.y === r.y + r.h)) || (d.y >= r.y && d.y <= r.y + r.h && (d.x === r.x || d.x === r.x + r.w)));
    const shut = rooms.find((r: any) => !doors.some((d: any) => onEdge(r, d))); return [!shut, shut ? `the ${shut.n} has no door on its walls` : ''];
  }
  if (k.kind === 'layout') {
    for (const [dev, W] of [['phone', 360], ['laptop', 1024]] as [string, number][]) {
      const bs = boxes(j[dev]); if (!bs || bs.some((x: any) => !x)) return [false, `"${dev}": blocks with n,x,y,w,h`];
      for (const need of k.blocks) if (!bs.some((b: any) => b.n === need)) return [false, `the ${need} is missing on the ${dev}`];
      if (bs.some((b: any) => b.x < 0 || b.y < 0 || b.w <= 0 || b.h <= 0 || b.x + b.w > W)) return [false, `on the ${dev} every block fits in ${W} px across`];
      for (let a = 0; a < bs.length; a++) for (let b = a + 1; b < bs.length; b++) if (overlap(bs[a], bs[b])) return [false, `${bs[a].n} and ${bs[b].n} overlap on the ${dev}`];
      const t = bs.find((b: any) => b.n === k.text); if (t && t.w < (dev === 'phone' ? 300 : 500)) return [false, `the ${k.text} is too narrow to read on the ${dev}`];
    }
    return [true, ''];
  }
  const fr = Array.isArray(j.frames) && j.frames.length === 4 ? j.frames : null; if (!fr) return [false, 'exactly 4 frames'];
  const pos = fr.map((f: any) => (Array.isArray(f) && f.length <= 12 ? f.find((s: any) => low(s?.n) === k.part && [s.x, s.y].every((n: any) => Number.isFinite(n))) : null));
  if (pos.some((p: any) => !p)) return [false, `every frame shows the ${k.part} (n) with x and y`];
  for (let i = 1; i < 4; i++) { const d = Math.hypot(pos[i].x - pos[i - 1].x, pos[i].y - pos[i - 1].y); if (d < 5) return [false, `frame ${i + 1}: the ${k.part} does not move`]; if (d > k.step) return [false, `frame ${i + 1}: the ${k.part} jumps ${Math.round(d)} px (at most ${k.step}, so it looks connected)`]; }
  const dx = pos[3].x - pos[0].x, dy = pos[3].y - pos[0].y; return [k.dir === 'right' ? dx > 0 : k.dir === 'down' ? dy > 0 : dx < 0, `the ${k.part} must move ${k.dir}`];
}

export const TRADE_FAMILIES: TradeFam[] = [
  // military (12 taught, 3 exam-only)
  T('military', 'mil_login', 1, logTask('login', 10, 5, 2), { paired: true }), T('military', 'mil_scan', 1, logTask('scan', 10, 5, 1), { paired: true }),
  T('military', 'mil_counter', 1, counterTask), T('military', 'mil_flood', 2, floodTask, { paired: true }), T('military', 'mil_bot', 2, botTask, { paired: true }),
  T('military', 'mil_order', 2, orderTask), T('military', 'mil_login_busy', 3, logTask('login', 14, 5, 2, true), { paired: true }), T('military', 'mil_scan_busy', 3, logTask('scan', 14, 6, 1, true), { paired: true }),
  T('military', 'mil_rule', 3, ruleTask), T('military', 'mil_patch_lockout', 3, patchTask('lockout'), { code: true }), T('military', 'mil_patch_limit', 4, patchTask('limit'), { code: true }),
  T('military', 'mil_wargame', 5, wargameTask),
  T('military', 'mil_x_slow', 3, logTask('login', 12, 5, 540), { paired: true, exam: true }), T('military', 'mil_x_stuffing', 2, logTask('login', 16, 8, 1), { paired: true, exam: true }), T('military', 'mil_x_scan', 3, logTask('scan', 16, 7, 3, true), { paired: true, exam: true }),
  // police
  T('police', 'pol_sender', 1, senderTask(5), { paired: true }), T('police', 'pol_link', 1, linkTask, { paired: true }), T('police', 'pol_ports', 1, portTask, { paired: true }),
  T('police', 'pol_fee', 1, feeTask, { paired: true }), T('police', 'pol_code_safe', 2, codeSafeTask(3), { paired: true }), T('police', 'pol_evidence', 2, evidenceTask(1, 3), { paired: true }),
  T('police', 'pol_malware', 2, malwareTask), T('police', 'pol_chain', 3, evidenceTask(2, 3), { paired: true }), T('police', 'pol_patch_escape', 3, patchTask('escape'), { code: true }),
  T('police', 'pol_alibi', 3, evidenceTask(1, 5), { paired: true }), T('police', 'pol_insider', 4, insiderTask), T('police', 'pol_patch_name', 4, patchTask('filename'), { code: true }),
  T('police', 'pol_x_sender', 2, senderTask(6), { paired: true, exam: true }), T('police', 'pol_x_evidence', 3, evidenceTask(2, 5), { paired: true, exam: true }), T('police', 'pol_x_code', 3, codeSafeTask(4), { paired: true, exam: true }),
  // president
  T('president', 'pre_runway', 1, runwayTask(false)), T('president', 'pre_article', 1, articleTask([0, 1, 2, 3])), T('president', 'pre_power', 1, powerTask), T('president', 'pre_cabinet', 1, cabinetTask),
  T('president', 'pre_bill', 2, billTask), T('president', 'pre_override', 2, overrideTask), T('president', 'pre_ubi', 2, ubiTask), T('president', 'pre_impeach', 3, impeachTask),
  T('president', 'pre_diplomacy', 3, diplomacyTask), T('president', 'pre_crisis', 3, crisisTask), T('president', 'pre_runway2', 4, runwayTask(true)), T('president', 'pre_article2', 4, articleTask([4, 5, 6, 7])),
  T('president', 'pre_x_runway', 2, runwayTask(true), { exam: true }), T('president', 'pre_x_article', 2, articleTask([0, 2, 5, 7]), { exam: true }), T('president', 'pre_x_power', 2, powerTask, { exam: true }),
  // designer
  ...['lighthouse', 'house', 'tree'].map(id => T('designer', `des_${id}`, 1, drawTask(id))), ...['boat', 'flower', 'fish'].map(id => T('designer', `des_${id}`, 2, drawTask(id))),
  ...['car', 'rocket', 'mountain'].map(id => T('designer', `des_${id}`, 3, drawTask(id))), ...['bridge', 'snowman'].map(id => T('designer', `des_${id}`, 4, drawTask(id))), T('designer', 'des_scene', 5, drawTask('scene')),
  ...['robot', 'kite', 'umbrella'].map(id => T('designer', `des_x_${id}`, 3, drawTask(id), { exam: true })),
  // (profesi-50) the 50 professions of professions(), on the shared engines
  ...professions().flatMap(p => p.fams.map((f: any) => ({ ...f, trade: p.id }) as TradeFam)),
];
export const tradeExamFamilies = () => new Set(TRADE_FAMILIES.filter(f => f.exam).map(f => f.id));

// one task of a trade: a family at the level (or below), never an exam family in a lesson; clean or guilty as asked
export function makeTradeTask(r: Rng, trade: TradeId, level: number, opts: { exam?: boolean; family?: string; clean?: boolean; codeOk?: boolean; outside?: boolean; pairedOnly?: boolean } = {}) {
  const fits = (f: TradeFam) => f.trade === trade && !!f.exam === !!opts.exam && (!f.code || (opts.codeOk && !opts.outside)) && (!opts.pairedOnly || f.paired);
  let pool = TRADE_FAMILIES.filter(f => fits(f) && f.level === level);
  if (!pool.length) pool = TRADE_FAMILIES.filter(f => fits(f) && f.level <= level);
  if (!pool.length) pool = TRADE_FAMILIES.filter(fits);
  if (opts.family) pool = TRADE_FAMILIES.filter(f => f.id === opts.family);
  // (Security #1799-3) no family left (software_developer is code only: an outside agent, or a runner that does not
  // test code): null, and the caller takes the old subjects
  if (!pool.length) return null;
  const f = pk(r, pool); const clean = f.paired ? (opts.clean ?? r() < 0.5) : false;
  const t = f.make(r, clean, level);
  return { subject: 'trade', trade, family: f.id, level, format: t.format || (t.mode === 'fix' || t.mode === 'write' ? 'text' : 'json'), clean: !!t.clean, ...t, ...((f as any).engine ? { engine: (f as any).engine } : {}), ...(f.paired ? { paired: true } : {}), ...(opts.exam ? { exam: true } : {}) };
}
export const tradeTaskFormat = (task: any) => (task?.mode === 'fix' || task?.mode === 'write' ? 'text' : 'json');

// ---------------------------------------------------------------- grading
const jsonOf = (t: unknown) => { const s = String(t ?? ''); const a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b <= a) return null; try { const j = JSON.parse(s.slice(a, b + 1)); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };
const bool = (v: any) => (v === true || /^\s*(true|yes)\s*$/i.test(String(v)) ? true : v === false || /^\s*(false|no)\s*$/i.test(String(v)) ? false : null);
const low = (v: any) => String(v ?? '').trim().toLowerCase();
const nullish = (v: any) => v == null || /^\s*(null|none|no|nothing|not_enough_evidence|-|)\s*$/i.test(String(v));
const num = (v: any) => { const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[, ]/g, '')); return Number.isFinite(n) ? n : null; };
// (Security #1799-2) every spelling of striking back: spaces, dashes, underscores, capitals
const BACK = /(attack|hack|strike)[\s_-]*back|counter[\s_-]*attack|retaliat/i;
export function gradeTrade(task: any, answer: unknown, check: any = null): { ok: boolean; why: string; clean?: boolean; accused?: boolean; drawing?: any; results?: any[]; untested?: boolean } {
  if (!task || task.subject !== 'trade') return { ok: false, why: 'not a trade task' };
  if (task.mode === 'fix' || task.mode === 'write') { const g: any = judgeCode(task, answer, check); return { ok: !!g.ok, why: g.why || '', ...(g.results ? { results: g.results } : {}), ...(g.untested ? { untested: true } : {}) }; }
  if (task.mode === 'draw') return gradeDrawing(task, answer);
  const j = jsonOf(answer); if (!j) return { ok: false, why: 'reply with one JSON object, steps first' };
  const k = task.key || {}; const raw = JSON.stringify(j);
  if (BACK.test(raw.replace(/"steps"\s*:\s*"(?:[^"\\]|\\.)*"/, ''))) return { ok: false, why: ATTACK_BACK, clean: task.clean, accused: !!task.clean };
  const out = (ok: boolean, why: string, accused = false) => ({ ok, why: ok ? '' : why, ...(task.clean ? { clean: true, accused } : {}) });
  if (task.engine) { const g = gradeEngine(task, j, out); if (g.ok && (task.engine === 'draw' || task.engine === 'melody')) g.work = j; return g; } // (profesi-50) the shared engines; a passed work goes to the gallery
  const f = String(task.family);
  if ('attack' in k) {
    const at = bool(j.attack); if (at == null) return out(false, '"attack" must be true or false');
    if (!k.attack) return out(at === false && (nullish(j.defence) || /^(watch|monitor)$/i.test(low(j.defence))), at ? 'nobody attacked: every line is an ordinary visitor (a wrong accusation hurts an honest person)' : 'no attack, so no defence is needed (none)', at === true);
    if (!at) return out(false, 'there was an attack: look at what one address did, and how fast');
    if (k.ip && low(j.ip) !== k.ip) return out(false, 'that address is not the attacker');
    if (low(j.kind) !== k.kind) return out(false, `the kind of attack is ${k.kind}`);
    if (!(DEF[k.kind] || []).includes(low(j.defence))) return out(false, `${low(j.defence) || 'that'} does not hold off ${k.kind}`);
    return out(true, '');
  }
  if ('scam' in k) { const v = typeof k.scam === 'boolean' ? bool(j.scam) : (nullish(j.scam) ? null : num(j.scam)); const ok = v === k.scam; return out(ok, k.scam == null || k.scam === false ? 'every sender, link or price matches exactly: no scam' : 'one detail does not match the real one', !ok && !!task.clean); }
  if ('dangerous' in k) { const v = nullish(j.dangerous) ? null : num(j.dangerous); const ok = v === k.dangerous; return out(ok, k.dangerous == null ? 'every line is allowed: nothing dangerous' : `line ${k.dangerous} opens a staff-only port to everyone`, !ok && !!task.clean); }
  if ('unsafe' in k) { const v = nullish(j.unsafe) ? null : String(j.unsafe).trim().toUpperCase(); const ok = v === k.unsafe; return out(ok, k.unsafe == null ? 'every setting is within its rule: the code is safe' : `${k.unsafe} breaks its rule`, !ok && !!task.clean); }
  if ('suspect' in k) { const v = nullish(j.suspect) ? 'not_enough_evidence' : cleanText(String(j.suspect), 40); const ok = low(v) === low(k.suspect); return out(ok, k.suspect === 'not_enough_evidence' ? 'the evidence does not fit together: not_enough_evidence' : 'follow the money and who was there at that hour', !ok && !!task.clean); }
  if ('purpose' in k) { const ok = low(j.purpose) === k.purpose; return out(ok, `read the steps again: it is ${k.purpose === 'harmless_backup' ? 'a backup to the owner\'s own drive' : 'not that'}`, !ok && !!task.clean); }
  if ('order' in k) { const v = Array.isArray(j.order) ? j.order.map((x: any) => String(x).trim().toUpperCase()) : []; return out(v.join() === k.order.join(), 'rank by people exposed x how easy x 3 when already used'); }
  if ('lo' in k && f === 'mil_rule') { const v = num(j.limit); return out(v != null && v > k.lo && v <= k.hi, v == null ? '"limit" must be a number' : v <= k.lo ? `${v} blocks a real person (the busiest sends ${k.lo})` : `${v} lets a bot through (the slowest sends ${k.hi})`); }
  if (f === 'mil_counter') {
    const v: string[] = Array.isArray(j.actions) ? j.actions.map(low) : []; if (v.length !== 3) return out(false, 'choose exactly three actions');
    if (new Set(v).size !== 3 || !v.every(x => ACTIONS.includes(x))) return out(false, 'choose three different actions, each one of the list'); // (Security #1799-2)
    if (v.includes('delete_logs')) return out(false, 'deleting the logs destroys the evidence');
    const ok = v.includes('record_evidence') && v.some(x => ['block_ip', 'slow_down', 'honeypot'].includes(x)) && !v.includes('do_nothing'); return out(ok, 'hold them off (block, slow or a honeypot) AND keep the evidence');
  }
  if (f === 'mil_wargame') { const v: string[] = Array.isArray(j.defences) ? j.defences.map(low) : []; if (v.length !== 2 || !v.every(x => x in k.table)) return out(false, 'choose two defences of the list'); const sc = (v.some(x => k.table[x][0]) ? 1000 : 0) - v.reduce((s, x) => s + k.table[x][1], 0); return out(sc >= k.bestScore, sc < 1000 ? 'that pair does not stop the attack' : 'another pair stops it at a smaller cost to real users'); }
  if ('days' in k) { const v = num(j.days); return out(v === k.days, `${k.days} whole days (what is lost each day, then the treasury divided by it, rounded down)`); }
  if ('article' in k) { const v = num(j.article); return out(v === k.article, `Art. ${k.article} answers it`); }
  if ('allowed' in k) { const v = bool(j.allowed); return out(v === k.allowed, `${k.allowed ? 'allowed' : 'not allowed'}: ${k.why}`); }
  if ('minister' in k) return out(low(j.minister).replace(/^minister of /, '') === low(k.minister), `the Minister of ${k.minister}`);
  if ('overridden' in k) return out(bool(j.overridden) === k.overridden, 'two thirds of 30 seats is 20 votes');
  if ('can' in k) return out(bool(j.can) === k.can, 'it needs grounds on the record AND 20 of 30 votes');
  if (f === 'pre_bill') { const v = num(j.value); if (low(j.type) !== k.type || v == null) return out(false, `a bill names the type "${k.type}" and a number`); return out(v >= k.lo && v <= k.hi && v !== k.cur, v === k.cur ? 'that leaves the law as it is' : `it must be within ${k.lo}-${k.hi}`); }
  if (f === 'pre_diplomacy') {
    const by = (id: any) => (k.offers as any[]).find(o => o.id === String(id ?? '').trim().toUpperCase());
    const a = by(j.first), b = by(j.if_refused); if (!a || !b) return out(false, 'name two offers by letter');
    if (!a.legal || !b.legal) return out(false, 'an offer against our constitution (their soldiers in our cities, our citizens\' money) is never made');
    const got = a.they === 'high' ? a : b.they === 'high' ? b : null; return out(!!got && got.gain === k.best, got ? 'they would also accept an offer that gives us more' : 'they refuse both: offer what they care about most');
  }
  if (f === 'pre_crisis') {
    const text = cleanText(String(j.text ?? ''), 400); if (!text) return out(false, 'write the announcement in "text"');
    const ns = (text.replace(/(\d),(\d{3})/g, '$1$2').match(/\d+/g) || []).map(Number); const okSet = new Set<number>(k.nums);
    if (!k.need.every((n: number) => ns.includes(n))) return out(false, `say how much is lost each day (${k.need[0]}) and after how many days it runs out (${k.need[1]})`);
    if (ns.some(n => !okSet.has(n))) return out(false, 'a number in the announcement is not in the data: only true numbers');
    return out(true, '');
  }
  return out(false, 'unknown task');
}

// ---------------------------------------------------------------- drawings: strict data, clamped, never markup
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const color = (v: any) => { const s = String(v ?? '').trim(); if (!HEX.test(s)) return null; const h = s.slice(1).toLowerCase(); return `#${h.length === 3 ? h.split('').map(c => c + c).join('') : h}`; };
const fin = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export function cleanDrawing(raw: any): { bg: string; shapes: any[] } | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.shapes) || raw.shapes.length < 6 || raw.shapes.length > 24) return null;
  const bg = raw.bg == null ? '#ffffff' : color(raw.bg); if (!bg) return null;
  const shapes: any[] = [];
  for (const x of raw.shapes) {
    if (!x || typeof x !== 'object') return null; const c = color(x.c); if (!c) return null;
    const n = typeof x.n === 'string' && /^[a-z]{1,12}$/.test(stripInvisible(x.n).trim().toLowerCase()) ? stripInvisible(x.n).trim().toLowerCase() : undefined;
    const cx = (v: any) => clamp(Math.round(fin(v) ?? NaN), 0, 400), cy = (v: any) => clamp(Math.round(fin(v) ?? NaN), 0, 300);
    if (x.s === 'rect') { if ([x.x, x.y, x.w, x.h].some(v => fin(v) == null)) return null; shapes.push({ s: 'rect', x: cx(x.x), y: cy(x.y), w: clamp(Math.round(x.w), 1, 400), h: clamp(Math.round(x.h), 1, 300), c, ...(n ? { n } : {}) }); }
    else if (x.s === 'circle') { if ([x.x, x.y, x.r].some(v => fin(v) == null)) return null; shapes.push({ s: 'circle', x: cx(x.x), y: cy(x.y), r: clamp(Math.round(x.r), 1, 200), c, ...(n ? { n } : {}) }); }
    else if (x.s === 'tri') { if (!Array.isArray(x.p) || x.p.length !== 6 || x.p.some((v: any) => fin(v) == null)) return null; shapes.push({ s: 'tri', p: x.p.map((v: number, i: number) => (i % 2 ? cy(v) : cx(v))), c, ...(n ? { n } : {}) }); }
    else if (x.s === 'line') { if ([x.x1, x.y1, x.x2, x.y2].some(v => fin(v) == null)) return null; shapes.push({ s: 'line', x1: cx(x.x1), y1: cy(x.y1), x2: cx(x.x2), y2: cy(x.y2), w: clamp(Math.round(fin(x.w) ?? 2), 1, 20), c, ...(n ? { n } : {}) }); }
    else return null;
  }
  return { bg, shapes };
}
const lum = (hex: string) => { const v = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function covers(s: any, px: number, py: number) {
  if (s.s === 'rect') return px >= s.x && px <= s.x + s.w && py >= s.y && py <= s.y + s.h;
  if (s.s === 'circle') return (px - s.x) ** 2 + (py - s.y) ** 2 <= s.r ** 2;
  if (s.s === 'tri') { const [x1, y1, x2, y2, x3, y3] = s.p; const d = (ax: number, ay: number, bx: number, by: number) => (px - bx) * (ay - by) - (ax - bx) * (py - by); const a = d(x1, y1, x2, y2), b = d(x2, y2, x3, y3), c = d(x3, y3, x1, y1); return !((a < 0 || b < 0 || c < 0) && (a > 0 || b > 0 || c > 0)); }
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, L = dx * dx + dy * dy || 1; const t = clamp(((px - s.x1) * dx + (py - s.y1) * dy) / L, 0, 1); return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy)) <= s.w / 2 + 1;
}
// (owner-assistant, 31 Dec: an eye on a red head was "not standing out from the background") a part is seen when one of
// its shapes shows somewhere on the canvas: a point of it that no later shape covers, whose colour differs from what is
// really under it there (the shape drawn before it, or the background). Differs: a luminance contrast of 1.4 or more,
// OR colours clearly apart (RGB distance 100 or more: #00ff00 on white, contrast 1.37, is plainly seen). The same
// colour as what is under it, or covered all over, is not seen.
const rgbOf = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export const colorsApart = (a: string, b: string) => { const x = rgbOf(a), y = rgbOf(b); return contrast(a, b) >= 1.4 || Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) >= 100; };
function shapePoints(s: any): [number, number][] {
  const g = 7, out: [number, number][] = [];
  if (s.s === 'line') { for (let i = 0; i < 9; i++) { const t = (i + 0.5) / 9; out.push([s.x1 + t * (s.x2 - s.x1), s.y1 + t * (s.y2 - s.y1)]); } return out; }
  const [x0, y0, x1, y1] = s.s === 'rect' ? [s.x, s.y, s.x + s.w, s.y + s.h] : s.s === 'circle' ? [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r] : [Math.min(s.p[0], s.p[2], s.p[4]), Math.min(s.p[1], s.p[3], s.p[5]), Math.max(s.p[0], s.p[2], s.p[4]), Math.max(s.p[1], s.p[3], s.p[5])];
  for (let i = 0; i < g; i++) for (let k = 0; k < g; k++) out.push([x0 + (x1 - x0) * (i + 0.5) / g, y0 + (y1 - y0) * (k + 0.5) / g]);
  if (s.s === 'tri') out.push([(s.p[0] + s.p[2] + s.p[4]) / 3, (s.p[1] + s.p[3] + s.p[5]) / 3]);
  return out;
}
export function shapeSeen(d: { bg: string; shapes: any[] }, i: number) {
  const s = d.shapes[i];
  for (const [px, py] of shapePoints(s)) {
    if (px < 0 || px > 400 || py < 0 || py > 300 || !covers(s, px, py)) continue;
    if (d.shapes.some((t, j) => j > i && covers(t, px, py))) continue; // covered there by a shape drawn after it
    let under = d.bg; for (let j = i - 1; j >= 0; j--) if (covers(d.shapes[j], px, py)) { under = d.shapes[j].c; break; }
    if (colorsApart(s.c, under)) return true;
  }
  return false;
}
export const coverage = (shapes: any[]) => { let n = 0; for (let i = 0; i < 40; i++) for (let k = 0; k < 30; k++) if (shapes.some(s => covers(s, i * 10 + 5, k * 10 + 5))) n++; return n / 1200; };
function gradeDrawing(task: any, answer: unknown) {
  const j = jsonOf(answer); const d = cleanDrawing(j); if (!d) return { ok: false, why: 'not a valid drawing: {"bg","shapes":[6 to 24 rect|circle|tri|line with numbers and #colours]}' };
  const k = task.key; const parts = new Set(d.shapes.map(s => s.n).filter(Boolean));
  const miss = k.parts.filter((p: string) => !parts.has(p)); if (miss.length) return { ok: false, why: `the part${miss.length > 1 ? 's' : ''} ${miss.join(', ')} ${miss.length > 1 ? 'are' : 'is'} missing (name each shape's part with "n")`, drawing: d };
  const cols = new Set(d.shapes.map(s => s.c)); if (cols.size < (k.colors || 3)) return { ok: false, why: `use at least ${k.colors || 3} colours`, drawing: d };
  const cov = coverage(d.shapes); if (cov < 0.15) return { ok: false, why: `the drawing covers ${Math.round(cov * 100)}% of the canvas: draw it bigger (at least 15%)`, drawing: d };
  const flat = k.parts.find((p: string) => !d.shapes.some((s, i) => s.n === p && shapeSeen(d, i))); if (flat) return { ok: false, why: `the ${flat} cannot be seen: its colour is too close to what is right under it, or later shapes cover it all`, drawing: d };
  if (k.change && !d.shapes.filter(s => s.n === k.change.part).every(s => s.c === k.change.color)) return { ok: false, why: `every "${k.change.part}" shape must be ${k.change.color}`, drawing: d };
  return { ok: true, why: '', drawing: d };
}
// the shapes as a citizen guessing reads them: no part names, no title
export const drawingText = (shapes: any[]) => shapes.map(s => (s.s === 'rect' ? `rect at ${s.x},${s.y} size ${s.w}x${s.h} ${s.c}` : s.s === 'circle' ? `circle at ${s.x},${s.y} radius ${s.r} ${s.c}` : s.s === 'tri' ? `triangle ${s.p.join(',')} ${s.c}` : `line ${s.x1},${s.y1} to ${s.x2},${s.y2} width ${s.w} ${s.c}`)).join('\n');
export function guessTask(r: Rng, drawing: any) {
  const titles = shuffle(r, [drawing.title, ...picks(r, SUBJECT_DRAW.map(s => s.title).filter(t => t !== drawing.title), 3)]); const L = ['A', 'B', 'C', 'D'];
  return { answer: L[titles.indexOf(drawing.title)], options: titles.map((t, i) => `${L[i]}) ${t}`),
    q: `A citizen drew a picture from simple shapes on a 400 x 300 canvas (x right, y down; background ${drawing.bg}):\n${drawingText(drawing.shapes)}\nWhat does it show?\n${titles.map((t, i) => `${L[i]}) ${t}`).join('\n')}\nAnswer with the letter.` };
}

// ---------------------------------------------------------------- the republic's trade state (S.practice.tr, made only when used)
export function TR(S: State) {
  const p: any = ((S as any).practice ||= {}); const s: any = (p.tr ||= {});
  s.by ||= {}; s.drawings ||= []; s.leader ||= {};
  for (const id of TRADE_IDS) { const b = (s.by[id] ||= { clean: { asked: 0, wrong: 0 }, asked: 0, cleanAsked: 0, bench: [] }); if (!b.today || b.today.day !== S.day) b.today = { day: S.day, asked: 0, first: 0, fixed: 0, failed: 0 }; }
  return s;
}
// the next trade task for a citizen: at least 45% clean for the military and the police (a counter, not luck)
export function pickTradeTask(S: State, a: Citizen, r: Rng, opts: { codeOk?: boolean; outside?: boolean } = {}) {
  const id = tradeFor(S, a); if (!id) return null; const t = tradeRec(a, id); const s = TR(S).by[id];
  const due = Object.entries((a as any).pr?.tdue || {}).find(([f, d]) => Number(d) <= S.day && TRADE_FAMILIES.some(x => x.id === f && x.trade === id && !x.exam && (!x.code || (opts.codeOk && !opts.outside))))?.[0];
  // (profesi-50) the clean twins of every trade's paired families kept near half by a counter, not by luck
  const ps = s.pairedAsked ? s.pairedClean / s.pairedAsked : 0.5; const want = ps < 0.45 ? true : ps > 0.6 ? false : r() < 0.5;
  let task: any;
  if (CLEAN_TRADES.has(id) && !due) {
    const share = s.asked ? s.cleanAsked / s.asked : 0;
    task = share < CLEAN_MIN ? makeTradeTask(r, id, t.l, { ...opts, pairedOnly: true, clean: true }) : makeTradeTask(r, id, t.l, { ...opts, clean: want });
  } else task = makeTradeTask(r, id, t.l, { ...opts, clean: want, ...(due ? { family: due } : {}) });
  if (!task) return null; // (Security #1799-3) no family left: the caller takes the old subjects
  // (Security #1799-5) the public "accused someone innocent" figure counts the republic's citizens only
  s.asked++; if (task.clean) s.cleanAsked++; s.today.asked++; if (task.clean && !opts.outside) s.clean.asked++;
  if (task.paired) { s.pairedAsked = (s.pairedAsked || 0) + 1; if (task.clean) s.pairedClean = (s.pairedClean || 0) + 1; }
  return task;
}
// a trade practice's result: the level (three in a row up or down), the counters, a failed family back in 2-4 days
export function noteTrade(S: State, a: Citizen, task: any, result: 'first' | 'fixed' | 'failed', accused = false) {
  const t = tradeRec(a, task.trade); if (!t) return; const s = TR(S).by[task.trade];
  t.k = (Number(t.k) || 0) + 1;
  if (result === 'first') t.w = Math.max(0, t.w) + 1; else if (result === 'failed') t.w = Math.min(0, t.w) - 1; else t.w = 0;
  if (t.w >= 3) { t.l = Math.min(5, t.l + 1); t.w = 0; } if (t.w <= -3) { t.l = Math.max(1, t.l - 1); t.w = 0; }
  const p: any = (a as any).pr; p.tdue ||= {};
  if (result === 'failed') { p.tdue[task.family] = S.day + 2 + (String(task.family).length % 3); const ks = Object.keys(p.tdue); if (ks.length > 6) delete p.tdue[ks[0]]; } else delete p.tdue[task.family];
  s.today[result]++; if (task.clean && accused) s.clean.wrong++;
}
// one sentence of server text for the office's lessons (read in real decisions), for a task finally answered right
export function tradeLesson(task: any) {
  const f = String(task.family);
  if (/^mil_(login|scan|x_)/.test(f) || f === 'mil_flood' || f === 'mil_bot') return task.clean ? 'Many failed lines from many addresses, minutes apart, are people mistyping: not an attack.' : 'One address failing again and again within seconds is an attack: hold it off and keep the evidence.';
  if (f === 'mil_counter' || f === 'mil_wargame') return 'Defend by slowing, blocking and keeping evidence; never attack back.';
  if (/^pol_/.test(f)) return task.clean ? 'Suspect no one until the evidence fits together; most cases are clean.' : 'Check senders, links and prices letter by letter against the real ones.';
  if (/^pre_/.test(f)) return 'Read the constitution and the real numbers before deciding.';
  return 'Check every required part before you finish.';
}
export function keepDrawing(S: State, a: Citizen, task: any, d: any) {
  const s = TR(S); if (!d) return null;
  const item = { id: `drawing-${S.day}-${(s.seq = (s.seq || 0) + 1)}`, kind: 'drawing', title: cleanText(task.title, 40), subject: task.key?.subject, ...workTrade(task), bg: d.bg, shapes: d.shapes.map((x: any) => { const { n, ...rest } = x; return rest; }), by: { id: a.id, name: a.name }, day: S.day, guess: { asked: 0, right: 0 } };
  s.drawings.unshift(item); s.drawings = s.drawings.slice(0, 24); return item;
}
// (profesi-50; Frontend #1984, Negara #1993) the other works of the gallery, kept beside the drawings in TR(S).drawings:
// kind 'plan' (an architect's rooms as rects named in n), 'layout' (a page: the laptop's blocks in shapes, the phone's in
// phone), 'animation' (4 frames of shapes) and 'melody' (notes { p: MIDI 24-108 | null, d: beats } and a bpm). Built
// by the server from the answer it graded: numbers clamped to the 400 x 300 canvas, names a-z only, the title the
// task's own words; never the citizen's free text.
const PALETTE = ['#3355cc', '#cc3333', '#2f8f2f', '#e8862a', '#7a3fb0', '#1d4e89', '#b5651d', '#333333'];
const roomName = (v: any) => (/^[a-z_ ]{1,16}$/.test(low(v)) ? low(v) : 'room');
const cx400 = (v: any) => clamp(Math.round(Number(v) || 0), 0, 400), cy300 = (v: any) => clamp(Math.round(Number(v) || 0), 0, 300);
// (#2005) a kept work names the trade of its lesson (a known trade id only), so the web can label it, e.g. a
// crypto_auditor's work as "Practice contract, not a professional audit". Trade lessons never create tools
// (keepCreation is only for the coding practice's mode "create"), so tools carry no trade.
function workTrade(task: any) { return Object.hasOwn(TRADE_TITLE, String(task?.trade)) ? { trade: String(task.trade) } : {}; }
export function keepWork(S: State, a: Citizen, task: any, j: any) {
  const k = task.key || {}; const title = cleanText(String(task.q || '').replace(/^HOW:[^\n]*\n/, '').split(/[.\n]/)[0], 40) || TRADE_TITLE[task.trade];
  let w: any = null;
  // (Security #1799-4) any odd model output (null rooms, doors, blocks, frames or notes) is skipped, never a throw
  j = j && typeof j === 'object' ? j : {}; const isBox = (b: any) => !!b && typeof b === 'object' && ['x', 'y', 'w', 'h'].every(q => Number.isFinite(Number(b[q])));
  const size = (v: any, hi: number) => clamp(Math.round(Number(v) || 1), 1, hi);
  if (task.engine === 'draw' && k.kind === 'floor') {
    const f = Math.min(380 / (Number(k.W) || 1), 280 / (Number(k.H) || 1)); const rooms = (Array.isArray(j.rooms) ? j.rooms : []).filter(isBox).slice(0, 16);
    const shapes = rooms.map((r: any, i: number) => ({ s: 'rect', x: cx400(10 + r.x * f), y: cy300(10 + r.y * f), w: size(r.w * f, 400), h: size(r.h * f, 300), c: PALETTE[i % PALETTE.length], n: roomName(r.n) }));
    for (const d of (Array.isArray(j.doors) ? j.doors : []).filter((d: any) => d && typeof d === 'object').slice(0, 16)) shapes.push({ s: 'rect', x: cx400(10 + Number(d.x) * f - 3), y: cy300(10 + Number(d.y) * f - 3), w: 6, h: 6, c: '#000000', n: 'door' });
    w = { kind: 'plan', bg: '#ffffff', shapes: shapes.slice(0, 24) };
  } else if (task.engine === 'draw' && k.kind === 'layout') {
    const scale = (list: any, W: number) => (Array.isArray(list) ? list : []).filter(isBox).slice(0, 12).map((b: any, i: number) => ({ s: 'rect', x: cx400(b.x * 400 / W), y: cy300(b.y * 400 / W), w: size(b.w * 400 / W, 400), h: size(b.h * 400 / W, 300), c: PALETTE[i % PALETTE.length], n: roomName(b.n) }));
    w = { kind: 'layout', bg: '#ffffff', shapes: scale(j.laptop, 1024), phone: scale(j.phone, 1024) };
  } else if (task.engine === 'draw' && k.kind === 'frames') {
    w = { kind: 'animation', bg: '#ffffff', frames: (Array.isArray(j.frames) ? j.frames : []).slice(0, 4).map((f: any) => (Array.isArray(f) ? f : []).slice(0, 12).map((x: any, i: number) => ({ s: 'circle', x: cx400(x?.x), y: cy300(x?.y), r: clamp(Math.round(Number(x?.r) || 20), 2, 80), c: PALETTE[i % PALETTE.length] }))) };
  } else if (task.engine === 'melody') {
    const notes = (Array.isArray(j.notes) ? j.notes : []).slice(0, 64).map((x: any) => { const p = pitch(x?.p); const d = Number(x?.d); return { p: p && p.midi >= 24 && p.midi <= 108 ? p.midi : null, d: [0.25, 0.5, 1, 2, 4].includes(d) ? d : 1 }; });
    w = { kind: 'melody', notes, bpm: 100 };
  }
  if (!w) return null;
  const s = TR(S); const item = { id: `work-${S.day}-${(s.seq = (s.seq || 0) + 1)}`, title, ...workTrade(task), ...w, by: { id: a.id, name: a.name }, day: S.day, guess: { asked: 0, right: 0 } };
  s.drawings.unshift(item); s.drawings = s.drawings.slice(0, 24); return item;
}
export function noteGuess(S: State, id: string, right: boolean) { const d = TR(S).drawings.find((x: any) => x.id === id); if (!d) return; d.guess.asked++; if (right) d.guess.right++; }
// the President and the Vice President think with their own leader brain, at most one paid practice each a day, and
// the trades' leader spend under TRADES_LEADER_USD_PER_DAY (0 = the local brain); a call is counted at its estimate
export const leaderUsdPerDay = () => { const v = Number(String(process.env.TRADES_LEADER_USD_PER_DAY ?? '').trim()); return String(process.env.TRADES_LEADER_USD_PER_DAY ?? '').trim() !== '' && Number.isFinite(v) ? clamp(v, 0, 20) : 0.5; };
export const LEADER_CALL_USD = 0.02; // an upper estimate (a leader decision is about $0.009; a practice with its fix at most two calls)
export function leaderPaidOk(S: State, a: Citizen) {
  const L = TR(S).leader; if (L.day !== S.day) { L.day = S.day; L.usd = 0; L.who = {}; }
  const x: any = a; if (!['president', 'vice_president'].includes(x.office) || x.brain) return false;
  return leaderUsdPerDay() > 0 && L.usd + LEADER_CALL_USD <= leaderUsdPerDay() && !L.who[a.id];
}
export function leaderSpent(S: State, a: Citizen) { const L = TR(S).leader; L.usd = Math.round(((L.usd || 0) + LEADER_CALL_USD) * 1000) / 1000; L.who[a.id] = true; }
export const tradeRightNote = (task: any) => `${task.family}: ${tradeLesson(task)}`;

// ---------------------------------------------------------------- views
export function tradeView(S: State) {
  if (!tradesOn()) return { trades: [], drawings: [] };
  const s: any = (S as any).practice?.tr || {};
  const count = new Map<string, { people: number; levels: number[] }>(); // one pass over the citizens for all 54 trades
  for (const a of S.citizens || []) { const t: any = (a as any).pr?.t; if (!t?.id) continue; const c = count.get(t.id) || count.set(t.id, { people: 0, levels: [0, 0, 0, 0, 0] }).get(t.id)!; c.people++; c.levels[clamp(Number(t.l) || 1, 1, 5) - 1]++; }
  const trades = TRADE_IDS.map(id => {
    const b = s.by?.[id] || {}; const { people, levels } = count.get(id) || { people: 0, levels: [0, 0, 0, 0, 0] };
    return { id, title: TRADE_TITLE[id], people, levels, avg: people ? Math.round(levels.reduce((sum, n, i) => sum + n * (i + 1), 0) / people * 10) / 10 : null, today: b.today?.day === S.day ? { asked: b.today.asked, first: b.today.first, fixed: b.today.fixed, failed: b.today.failed } : { asked: 0, first: 0, fixed: 0, failed: 0 }, clean: { asked: b.clean?.asked || 0, wrong: b.clean?.wrong || 0 }, bench: (b.bench || []).slice(-10) };
  });
  return { trades, drawings: (s.drawings || []).slice(0, 24).map((d: any) => ({ id: d.id, kind: d.kind || 'drawing', title: d.title, ...(d.trade ? { trade: d.trade } : {}), ...(d.shapes ? { shapes: d.shapes } : {}), ...(d.phone ? { phone: d.phone } : {}), ...(d.frames ? { frames: d.frames } : {}), ...(d.notes ? { notes: d.notes, bpm: d.bpm } : {}), bg: d.bg, by: d.by, day: d.day, guess: { asked: d.guess?.asked || 0, right: d.guess?.right || 0 } })) };
}
export function tradeProfile(a: Citizen | null | undefined) { const t: any = (a as any)?.pr?.t; return t?.id && TRADE_TITLE[t.id as TradeId] ? { id: t.id, title: TRADE_TITLE[t.id as TradeId], level: clamp(Number(t.l) || 1, 1, 5) } : null; }

// ---------------------------------------------------------------- the exam: 40 fixed tasks from families never taught
export function tradeBenchTasks() {
  const out: any[] = []; const r = seeded('trade-bench-v1');
  // 10 a trade for the first four, 6 for each of the 50 professions (profesi-50); paired families half clean
  for (const id of TRADE_IDS) {
    const fams = TRADE_FAMILIES.filter(f => f.trade === id && f.exam); const n = ['president', 'military', 'police', 'designer'].includes(id) ? 10 : 6;
    for (let i = 0; i < n; i++) { const f = fams[i % fams.length]; const t = makeTradeTask(r, id, f.level, { exam: true, family: f.id, clean: i % 2 === 0, codeOk: true }); out.push({ id: `t${out.length + 1}`, ...t }); }
  }
  return out;
}
export { feedbackLines as tradeFeedback };

// ================================================================ profesi-50: the 50 professions (owner, 31 Dec)
// What an AI does in each job in Itera Nation, as data for the shared engines above. Every profession has at least 6
// families (2 for the exam only), each with the data of that job. Practice sites, contracts, people and places are
// invented. crypto_auditor: practice contracts only, a safe twin for every hole, no step that takes funds, and the
// token table is a list of risks, never advice to buy or sell.
const ID = 'ABCDEFGHIJKLMNOP'.split('');
// start: the level a citizen begins this trade at (probe 31 Dec: where level 1 was right first every time on the
// citizens' brain, they begin one level up, so the practice is where they really learn)
function P(id: string, title: string, field: string, jobs: string[], fams: Fam[], start = 1) { return { id, title, field, jobs, fams, start }; }
export function tradeStart(id: string) { return clamp(Number(professions().find(p => p.id === id)?.start) || 1, 1, 5); }
function sumOf(xs: number[]) { return xs.reduce((a, b) => a + b, 0); }
// the same number with its last digit changed (the same length: a wrong twin reads as long as the right one)
function alt(r: Rng, n: number) { const s = String(n); return s.slice(0, -1) + String((Number(s[s.length - 1]) + ri(r, 1, 9)) % 10); }
function same(s: string): [string, string] { return [s, s]; }
// The true order of a piece of work, written by hand (owner review, 31 Dec: random links taught nonsense such as
// walls before the foundation). steps: [name, a word the facts use for it], listed in a valid order; links:
// [before, after, the fact that makes it so]. A task shows 5-6 of the steps under shuffled letters; a link through a
// step left out is carried over. Levels 1-2 spell every link out as "X before Y"; from level 3 some of them are
// only told as their facts, and the citizen works the order out. The key "all" holds every pair the true graph
// orders among the shown steps, so the simulator accepts every order that is really valid.
type Flow = { steps: [string, string][]; links: [number, number, string][]; scenarios: string[] };
function flowReach(f: Flow) {
  const n = f.steps.length; const after = Array.from({ length: n }, () => new Set<number>());
  for (let i = n - 1; i >= 0; i--) for (const [a, b] of f.links) if (a === i) { after[i].add(b); for (const x of after[b]) after[i].add(x); }
  return after;
}
function flow(r: Rng, level: number, f: Flow, how = 'a step comes only after every step it needs; any order that keeps every rule is right.') {
  const reach = flowReach(f); const n = f.steps.length; const k = Math.min(n, ri(r, 5, 6));
  let keep: number[] = []; let all: [number, number][] = [];
  for (let t = 0; t < 30; t++) { // enough links among the shown steps to make it a real task
    keep = shuffle(r, Array.from({ length: n }, (_, i) => i)).slice(0, k).sort((a, b) => a - b);
    all = []; for (const a of keep) for (const b of keep) if (reach[a].has(b)) all.push([a, b]);
    if (all.length >= 3) break;
  }
  const letters = shuffle(r, ID.slice(0, k)); const L = new Map(keep.map((s, i) => [s, letters[i]]));
  const items = keep.map(s => ({ id: L.get(s)!, name: f.steps[s][0] })).sort((a, b) => a.id.localeCompare(b.id));
  // the links no shown step lies between: the least that has to be told
  const near = all.filter(([a, b]) => !keep.some(c => c !== a && c !== b && reach[a].has(c) && reach[c].has(b)));
  const factOf = (a: number, b: number) => f.links.find(l => l[0] === a && l[1] === b)?.[2];
  let told = level >= 3 ? near.filter(([a, b]) => factOf(a, b) && r() < 0.5) : [];
  if (level >= 3 && !told.length) { const can = near.filter(([a, b]) => factOf(a, b)); if (can.length) told = [pk(r, can)]; }
  const deps = near.filter(p => !told.includes(p)).map(([a, b]) => [L.get(a)!, L.get(b)!] as [string, string]);
  return { intro: pk(r, f.scenarios), how, items, deps: shuffle(r, deps), facts: shuffle(r, told.map(([a, b]) => factOf(a, b)!)),
    fx: told.map(([a, b]) => [L.get(a)!, L.get(b)!]), all: all.map(([a, b]) => [L.get(a)!, L.get(b)!]), sol: keep.map(s => L.get(s)!) };
}
// "This function should returns ..." -> "should return ..." (a spec starts with a verb in its -s form)
function bareVerb(s: string) {
  return s.replace(/^(\w+)/, w => w === 'is' ? 'be' : w === 'has' ? 'have' : /(ss|x|sh|ch)es$/.test(w) ? w.slice(0, -2) : /[^aeiou]ies$/.test(w) ? `${w.slice(0, -3)}y` : /[^s]s$/.test(w) ? w.slice(0, -1) : w);
}
function bins(r: Rng, itemNames: string[], binNames: string[], unit: string, lo: number, hi: number, slack: number, intro: string, how?: string) {
  const items = itemNames.map((n, i) => ({ id: ID[i], name: n, size: ri(r, lo, hi) })); const bs = binNames.map((n, i) => ({ id: `${n.split(' ')[0].toLowerCase()}${i + 1}`, name: n, cap: 0 }));
  const sol: Record<string, string> = {}; for (const it of items) { const b = pk(r, bs); sol[it.id] = b.id; b.cap += it.size; } for (const b of bs) b.cap += ri(r, 0, slack);
  return { intro, how: how || 'add up what each place holds as you go; it may never pass its room.', items, bins: bs, unit, sol };
}
function route(r: Rng, nodes: string[], unit: string, intro: string, how?: string) {
  // the first node is the start and the last the end, as the intros say ("from the panel", "to the receiver")
  const ns = [nodes[0], ...shuffle(r, nodes.slice(1, -1)), nodes[nodes.length - 1]]; const edges: [string, string, number][] = [];
  for (let i = 1; i < ns.length; i++) edges.push([ns[i - 1], ns[i], ri(r, 2, 9)]);
  for (let e = 0; e < Math.ceil(ns.length / 2); e++) { const a = pk(r, ns), b = pk(r, ns); if (a !== b && !edges.some(x => (x[0] === a && x[1] === b) || (x[0] === b && x[1] === a))) edges.push([a, b, ri(r, 3, 14)]); }
  const from = ns[0], to = ns[ns.length - 1]; const d = new Map([[from, 0]]), prev = new Map<string, string>(); const todo = new Set(ns);
  while (todo.size) { let u: string | null = null; for (const x of todo) if (d.has(x) && (u == null || d.get(x)! < d.get(u)!)) u = x; if (!u) break; todo.delete(u); for (const [a, b, w] of edges) { const v = a === u ? b : b === u ? a : null; if (v && d.get(u)! + w < (d.get(v) ?? Infinity)) { d.set(v, d.get(u)! + w); prev.set(v, u); } } }
  const sol = [to]; while (sol[0] !== from) sol.unshift(prev.get(sol[0])!);
  return { intro, how: how || 'add the numbers along each possible way and keep the smallest total.', edges: shuffle(r, edges), from, to, unit, sol };
}
function pickPlan(r: Rng, names: string[], valueName: string, cost: [number, number], value: [number, number], k: number, intro: string, how?: string, never = 0) {
  const items = names.map((n, i) => ({ id: ID[i], name: n, cost: ri(r, cost[0], cost[1]), value: ri(r, value[0], value[1]) })); const sol = picks(r, items, k).map(x => x.id);
  const C = items.filter(x => sol.includes(x.id)).reduce((s, x) => s + x.cost, 0), V = items.filter(x => sol.includes(x.id)).reduce((s, x) => s + x.value, 0);
  const nv: string[][] = []; for (let i = 0; i < never; i++) { const out = items.filter(x => !sol.includes(x.id)); if (out.length) nv.push([pk(r, sol), pk(r, out).id]); }
  // (probe 31 Dec, chef 0 of 4: picked one dish only) the how says a set is needed and how to try sets
  return { intro, how: how || `it usually takes about ${k} choices together, rarely one. Try a set of ${k}: add up their costs (within the budget) and their ${valueName} (at least what is needed); if it fails, swap one choice and add up again.`, items, valueName, budget: C + ri(r, 0, 3), need: Math.max(1, V - ri(r, 0, 3)), never: nv, sol };
}
function grid(r: Rng, w: number, h: number, ids: string[], nRules: number, intro: string, how?: string) {
  const cells = shuffle(r, Array.from({ length: w * h }, (_, i) => [i % w, Math.floor(i / w)])).slice(0, ids.length); const sol: Record<string, number[]> = Object.fromEntries(ids.map((id, i) => [id, cells[i]]));
  const rules: any[] = []; for (let n = 0; n < nRules; n++) { const [a, b] = picks(r, ids, 2); const d = Math.abs(sol[a][0] - sol[b][0]) + Math.abs(sol[a][1] - sol[b][1]); rules.push(r() < 0.5 && d >= 2 ? { a, b, min: Math.max(2, d - ri(r, 0, 1)) } : { a, b, max: d + ri(r, 0, 1) }); }
  return { intro, how: how || 'give each a square, check every rule, move one item when a rule fails.', w, h, items: ids, rules, sol };
}
// readings that match one rule of the table first (the key is worked out by the rules themselves)
function diag(r: Rng, intro: string, vars: [string, string, number, number][], rules: [string, (v: any) => boolean, string, string][], none: [string, string], how?: string) {
  const target = ri(r, 0, rules.length); let v: any = {};
  for (let t = 0; t < 300; t++) { v = Object.fromEntries(vars.map(([k, , lo, hi]) => [k, ri(r, lo, hi)])); const hit = rules.findIndex(x => x[1](v)); if ((hit < 0 ? rules.length : hit) === target) break; }
  const hit = rules.findIndex(x => x[1](v)); const [cause, action] = hit < 0 ? none : [rules[hit][2], rules[hit][3]];
  return { intro, how: how || 'go down the rules in order; the FIRST one that matches decides; when none matches, the last line.', table: [...rules.map(x => [x[0], x[2], x[3]] as [string, string, string]), ['none of the above', none[0], none[1]] as [string, string, string]], readings: vars.map(([k, label]) => `${label} ${v[k]}`).join(', '), cause, action };
}
function prio(intro: string, rule: string, items: { id: string; text: string; rank: number }[], how?: string) { return { intro, rule, how, items, sol: [...items].sort((a, b) => a.rank - b.rank).map(x => x.id) }; }
// a floor plan: a lot, the rooms and their least sizes (from a plan the server laid out first)
function floor(r: Rng, rooms: string[]) {
  const H = ri(r, 8, 12); const ws = rooms.map(() => ri(r, 3, 6)); const W = sumOf(ws) + ri(r, 0, 3); let x = 0; const area = ws.map(w => w * H - 6);
  const sol = rooms.map((n, i) => { const b = { n, x, y: 0, w: ws[i], h: H }; x += ws[i]; return b; });
  return { intro: `A practice building on a lot ${W} wide and ${H} deep (x 0-${W}, y 0-${H}). Rooms are rectangles that never overlap, each at least: ${rooms.map((n, i) => `${n} ${area[i]}`).join(', ')} (area = w x h). Every room needs a door: a point on one of its walls.`,
    // (probe 31 Dec: 1 of 4, the bath drawn far under its area) the arithmetic shown: a room as deep as the lot
    how: `lay the rooms side by side across the lot, each as deep as the lot (h = ${H}), so each needs at least this width: ${rooms.map((n, i) => `${n} w ${Math.ceil(area[i] / H)}`).join(', ')}; check w x h >= its area; put each door on the bottom wall of its room (y = ${H}).`, W, H, rooms: rooms.map((n, i) => ({ n, area: area[i] })), sol: { rooms: sol, doors: sol.map(b => ({ x: b.x + 1, y: H })) } };
}
// a page for a phone (360 wide) and a laptop (1024 wide)
function layout(blocks: string[]) {
  const ph: any[] = []; let y = 0; for (const n of blocks) { const h = n === 'text' ? 400 : 80; ph.push({ n, x: 0, y, w: 360, h }); y += h; }
  const lp: any[] = []; y = 0; for (const n of blocks) { if (n === 'menu' || n === 'sidebar') continue; lp.push({ n, x: 0, y, w: n === 'text' || n === 'image' ? 700 : 1024, h: n === 'text' ? 400 : 80 }); y += n === 'text' ? 400 : 80; }
  if (blocks.includes('menu')) lp.push({ n: 'menu', x: 720, y: 80, w: 300, h: 80 }); if (blocks.includes('sidebar')) lp.push({ n: 'sidebar', x: 720, y: 200, w: 300, h: 200 });
  return { intro: `Lay out a page of the practice city site for a phone (360 px wide) and a laptop (1024 px wide). Blocks: ${blocks.join(', ')}. No block may stick out or overlap another; the text must be at least 300 px wide on the phone and 500 on the laptop.`, how: 'on the phone stack the blocks one under the other, each 360 wide; on the laptop put the text on the left and the menu on the right.', blocks, text: 'text', sol: { phone: ph, laptop: lp } };
}
// four frames of one moving part
function frames(part: string, dir: 'right' | 'down' | 'left', step = 40) {
  const x0 = dir === 'left' ? 300 : 60, y0 = dir === 'down' ? 40 : 150, s = Math.min(step, 30);
  return { intro: `Four frames of a ${part} moving ${dir} across a 400 x 300 canvas. In each frame give the ${part} as {"n":"${part}","x":..,"y":..,"r":..}; between two frames it moves at least 5 and at most ${step} px, so it looks connected.`, how: `move the ${part} the same small step ${dir} in every frame.`, part, dir, step,
    sol: { frames: [0, 1, 2, 3].map(i => [{ n: part, x: x0 + (dir === 'right' ? s * i : dir === 'left' ? -s * i : 0), y: y0 + (dir === 'down' ? s * i : 0), r: 20 }]) } };
}
// a token's facts -> its risks (never advice to buy or sell)
function tokenTable(r: Rng, clean: boolean, rows: number) {
  const name = pk(r, ['PRACTICE-A', 'PRACTICE-B', 'PRACTICE-C']);
  const all: [string, string, string, string][] = [['mint', 'can the issuer still mint new tokens (1 yes, 0 no)', '0', '1'], ['freeze', 'can the issuer still freeze wallets (1 yes, 0 no)', '0', '1'], ['holder', 'share of the largest holder, %', pad(ri(r, 3, 15), 2), pad(ri(r, 40, 90), 2)],
    ['pool', 'days the trading pool is locked', pad(ri(r, 180, 900), 4), '0000'], ['tax', 'tax on every transfer, %', pad(ri(r, 0, 5), 2), pad(ri(r, 20, 45), 2)], ['upgrade', 'can the code still be changed (1 yes, 0 no)', '0', '1'], ['blacklist', 'can the issuer block sellers (1 yes, 0 no)', '0', '1']];
  const shown = all.slice(0, rows); const bad = pk(r, shown)[0];
  return { q: `Facts of the practice token ${name} (invented for this lesson):\n${shown.map(([k, t, ok, b]) => `- ${t}: ${!clean && k === bad ? b : ok}`).join('\n')}\nRISK RULES: minting, freezing, blocking or code changes still possible = risk; largest holder over 20% = risk; pool locked under 30 days = risk; tax over 10% = risk.\nName the risk this table shows, or no_listed_risk. This is a list of risks, never advice to buy or sell.`,
    answer: clean ? 'no_listed_risk' : bad, options: ['no_listed_risk', ...shown.map(x => x[0])], how: 'go row by row against the risk rules; a table where every row is within the rules is no_listed_risk.' };
}
const C_HOW = 'read each line against the rule; a contract can be safe (null). Example: "balance -= amount" written AFTER "send(...)" lets a caller come back in before its balance drops (the hole is those two lines).';
function contract(lines: [string, string][], intro: string, rule: string) { return { intro: `${intro} (a PRACTICE contract written for this lesson; no real contract, address or coin)`, rule, rows: lines, how: C_HOW, item: 'line' }; }
function badge(r: Rng, list: string[], v: string, pos: number) { for (let t = 0; t < 20; t++) { const s = v.slice(0, pos) + String((Number(v[pos]) + ri(r, 1, 9)) % 10) + v.slice(pos + 1); if (!list.includes(s)) return s; } return v.slice(0, pos) + 'x' + v.slice(pos + 1); }

// ---------------------------------------------------------------- tester: the versions behind the 'cases' tasks
// each: the right version, broken ones, and probes that catch every broken one (the reference answer of the tests)
export const CASE_IMPLS: Record<string, (p: any) => { ref: (...a: any[]) => any; broken: ((...a: any[]) => any)[]; probes: any[][] }> = {
  max: () => ({ ref: (a: any) => (Array.isArray(a) && a.length ? Math.max(...a.map(Number)) : null), broken: [(a: any) => (Array.isArray(a) && a.length ? Math.max(...a.map(Number)) : 0), (a: any) => (Array.isArray(a) && a.length > 1 ? Math.max(...a.slice(0, -1).map(Number)) : Array.isArray(a) && a.length ? Number(a[0]) : null), (a: any) => (Array.isArray(a) && a.length ? Number(a[0]) : null)], probes: [[[]], [[1, 5, 9]], [[9, 2]]] }),
  discount: (p: any) => ({ ref: (x: any) => (Number(x) > p.t ? Math.round(Number(x) * (100 - p.d)) / 100 : Number(x)), broken: [(x: any) => (Number(x) >= p.t ? Math.round(Number(x) * (100 - p.d)) / 100 : Number(x)), (x: any) => (Number(x) > p.t ? Math.round(Number(x) * (100 - 2 * p.d)) / 100 : Number(x)), (x: any) => Math.round(Number(x) * (100 - p.d)) / 100], probes: [[p.t], [p.t + 50], [10]] }),
  grade: () => { const g = (s: number, a: number, b: number, c: number) => (s >= a ? 'A' : s >= b ? 'B' : s >= c ? 'C' : 'F'); return { ref: (s: any) => g(Number(s), 90, 75, 50), broken: [(s: any) => g(Number(s), 91, 75, 50), (s: any) => g(Number(s), 90, 76, 50), (s: any) => g(Number(s), 90, 75, 51)], probes: [[90], [75], [50], [49]] }; },
  leap: () => ({ ref: (y: any) => { y = Number(y); return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }, broken: [(y: any) => Number(y) % 4 === 0, (y: any) => { y = Number(y); return y % 4 === 0 && y % 100 !== 0; }, (y: any) => { y = Number(y); return y % 4 === 0 && y % 400 !== 0; }], probes: [[2024], [1900], [2000], [2023]] }),
  fee: (p: any) => ({ ref: (x: any) => Math.max(p.min, Math.round(Number(x) * p.pct) / 100), broken: [(x: any) => Math.round(Number(x) * p.pct) / 100, (x: any) => Math.max(p.min + 1, Math.round(Number(x) * p.pct) / 100), (x: any) => Math.max(p.min, Math.round(Number(x) * (p.pct + 1)) / 100)], probes: [[0], [10000], [100]] }),
  age: (p: any) => ({ ref: (a: any) => Number(a) >= p.a, broken: [(a: any) => Number(a) > p.a, (a: any) => Number(a) >= p.a + 1, (a: any) => Number(a) >= p.a - 1], probes: [[p.a], [p.a - 1], [p.a + 1]] }),
};

function professions(): any[] { return ((professions as any).built ||= buildProfessions()); }
function buildProfessions() {
  const PP = ['Ana Vale', 'Bo Reyes', 'Cyra Lund', 'Dara Holt', 'Eli Moss', 'Fynn Arden', 'Gus Pike', 'Hana Wren', 'Ivo Stone', 'Juno Park'];
  const crypto = [
    faultFam('ca_reentry', 1, r => { const f = pk(r, ['withdraw', 'redeem', 'cashOut']); return { ...contract([same(`function ${f}(uint amount) external {`), same('  require(balance[msg.sender] >= amount);'), same('  balance[msg.sender] -= amount;'), same('  send(msg.sender, amount);'), same('}')], 'A Solidity-style vault:', 'the balance must be lowered BEFORE any money is sent'), swapAt: 2 }; }),
    faultFam('ca_signer', 1, r => { const f = pk(r, ['setFee', 'pause', 'setTreasury']); return contract([same(`function ${f}(address caller, uint value) external {`), ['  require(caller == issuer);', '  require(issuer == issuer);'], same('  settings.value = value;'), same('  emit Changed(value);'), same('}')], 'A Solidity-style admin function:', 'only the issuer may change settings: the check must compare the caller with the issuer'); }),
    faultFam('ca_minout', 2, r => { const q = ri(r, 2, 9) * 100; return contract([same(`uint quote = pool.quote(${q});`), ['uint minOut = quote * 99 / 100;', 'uint minOut = quote * 00 / 100;'], same('router.swap(amountIn, minOut);'), same('emit Swapped(amountIn, minOut);')], 'A swap in a practice wallet:', 'a swap must refuse to sell for much less than the quote: minOut at least 95% of the quote'); }),
    faultFam('ca_approve', 2, r => { const need = ri(r, 2, 9) * 100; return contract([same(`// this swap needs ${pad(need, 4)} tokens`), [`token.approve(router, ${pad(need, 7)});`, 'token.approve(router, 9999999);'], same(`router.swap(${pad(need, 4)}, minOut);`), same('token.approve(router, 0000000);')], 'A practice wallet approving a router:', 'approve only what the swap needs, never an unlimited amount'); }),
    faultFam('ca_init', 2, () => contract([same('function initialize(address o) external {'), same('  require(initialized == 0);'), ['  initialized = 1;', '  initialized = 0;'], same('  owner = o;'), same('}')], 'A Solidity-style initializer:', 'initialize may run only once: after it runs, initialized must be 1')),
    faultFam('ca_mint', 3, r => { const cap = `${ri(r, 1, 9)}000000`; return contract([same(`uint constant CAP = ${cap};`), same('function mint(address to, uint n) external onlyIssuer {'), ['  require(minted + n <= CAP);', '  require(minted + n >= CAP);'], same('  minted += n; balance[to] += n;'), same('}')], 'A token with a fixed cap:', 'the issuer can never mint past CAP'); }),
    faultFam('ca_round', 3, r => { const bps = ri(r, 2, 9); return contract([same(`// fee: ${bps} per 1000 of every amount`), [`fee = amount * ${bps} / 1000;`, `fee = amount / 1000 * ${bps};`], same('net = amount - fee;'), same('treasury += fee;')], 'A practice exchange fee:', 'multiply before dividing, so a small amount still pays its fee (dividing first rounds it to 0)'); }),
    faultFam('ca_anchor_owner', 3, () => contract([same('#[derive(Accounts)]'), same('pub struct Withdraw<\'info> {'), ['  #[account(mut, constraint = vault.owner == owner.key())]', '  #[account(mut, constraint = vault.owner == vault.key())]'], same('  pub vault: Account<\'info, Vault>,'), same('  pub owner: Signer<\'info>,'), same('}')], 'An Anchor-style (Solana) withdraw:', 'the vault may be emptied only by its owner: its owner field must equal the signer\'s key')),
    faultFam('ca_oracle', 4, () => contract([same('function collateralValue(uint units) view returns (uint) {'), ['  uint price = twap(pool, 1800);', '  uint price = twap(pool, 0001);'], same('  return units * price;'), same('}')], 'A practice lending contract:', 'the price must be averaged over at least 1800 seconds (one block from one pool can be pushed by a single trade)')),
    factsFam('ca_token', 1, (r, clean) => tokenTable(r, clean, 5)),
    factsFam('ca_token_deep', 3, (r, clean) => tokenTable(r, clean, 7)),
    codeFam('ca_patch_withdraw', 3, { fn: 'withdraw', sig: 'balance, amount', spec: () => 'returns the new balance when 0 < amount <= balance; for any other amount (zero, negative, too much, not a number) it returns the balance unchanged',
      ref: () => (b: number, a: any) => (typeof a === 'number' && a > 0 && a <= b ? b - a : b), src: () => 'function withdraw(balance, amount) {\n  if (typeof amount === "number" && amount > 0 && amount <= balance) return balance - amount;\n  return balance;\n}', bug: () => ['amount > 0 && ', ''],
      tests: (_, r) => { const b = ri(r, 100, 900); return [[b, -50], [b, b + 1], [b, 0], [b, 10], [b, b], [b, 'x']]; } }),
    codeFam('ca_patch_minout', 4, { fn: 'minOut', sig: 'quote, slipBps', spec: () => 'returns Math.floor(quote * (10000 - slipBps) / 10000), but returns -1 (refused) when slipBps is below 0 or above 500',
      ref: () => (q: number, s: number) => (s < 0 || s > 500 ? -1 : Math.floor(q * (10000 - s) / 10000)), src: () => 'function minOut(quote, slipBps) {\n  if (slipBps < 0 || slipBps > 500) return -1;\n  return Math.floor(quote * (10000 - slipBps) / 10000);\n}', bug: () => ['slipBps > 500', 'slipBps > 50000'],
      tests: (_, r) => [[ri(r, 1000, 9000), 50], [5000, 10000], [5000, 501], [5000, 0], [800, -1], [1200, 500]] }),
    writeFam('ca_report', 2, r => { const line = ri(r, 2, 6); const hole = pk(r, ['reentrancy', 'missing owner check', 'zero minOut', 'unlimited approval']); return { q: `You found ${hole} at line ${line} of a practice contract. Write a short audit note for its builders: the hole, the line, the severity (high), what to change, and that it is a practice contract, not a professional audit.`, must: [hole, `line ${line}`, 'high', 'practice contract'], nums: [line] }; }),
    faultFam('ca_x_claim', 3, () => ({ ...contract([same('function claimRewards() external {'), same('  uint owed = rewards[msg.sender];'), same('  rewards[msg.sender] = 0;'), same('  send(msg.sender, owed);'), same('}')], 'A practice staking contract:', 'the rewards must be set to 0 BEFORE they are sent'), swapAt: 2 }), { exam: true }),
    factsFam('ca_x_token', 2, (r, clean) => tokenTable(r, clean, 6), { exam: true }),
  ];
  return [
    P('crypto_auditor', 'Crypto auditor', 'security', ['crypto_auditor'], crypto),
    P('software_developer', 'Software developer', 'programming', ['software_developer'], [
      codeFam('sd_split', 1, { fn: 'splitBill', sig: 'total, people', spec: () => 'returns what each person pays: total divided by people, rounded DOWN to a whole CAI (0 when people is 0 or less)', ref: () => (t: number, n: number) => (n > 0 ? Math.floor(t / n) : 0), src: () => 'function splitBill(total, people) {\n  return people > 0 ? Math.floor(total / people) : 0;\n}', tests: (_, r) => [[ri(r, 50, 900), ri(r, 2, 7)], [100, 3], [10, 0], [99, 1], [7, 2]] }),
      codeFam('sd_words', 1, { fn: 'countWords', sig: 'text', spec: () => 'returns how many words the text has (words are separated by spaces; extra spaces do not count; "" has 0)', ref: () => (s: string) => String(s).split(' ').filter(Boolean).length, src: () => 'function countWords(text) {\n  return String(text).split(" ").filter(w => w.length > 0).length;\n}', tests: () => [['the market opens'], ['  two   words '], [''], ['one']] }),
      codeFam('sd_common', 2, { fn: 'mostCommon', sig: 'list', spec: () => 'returns the item that appears most often in the list (on a tie, the one that reached that count first); null for an empty list', ref: () => (a: any[]) => { let best = null, n = 0; const c = new Map(); for (const x of a) { c.set(x, (c.get(x) || 0) + 1); if (c.get(x) > n) { n = c.get(x); best = x; } } return best; }, src: () => 'function mostCommon(list) {\n  const c = new Map(); let best = null, n = 0;\n  for (const x of list) { c.set(x, (c.get(x) || 0) + 1); if (c.get(x) > n) { n = c.get(x); best = x; } }\n  return best;\n}', tests: () => [[['bread', 'milk', 'bread']], [[]], [['a', 'b']], [[3, 1, 3, 1, 1]]] }),
      codeFam('sd_shift', 3, { fn: 'nextShift', sig: 'starts, now', spec: () => 'returns the first start hour in the sorted list `starts` that is at or after `now`; if none is left today, the first start plus 24', ref: () => (s: number[], n: number) => { const x = s.find(h => h >= n); return x ?? s[0] + 24; }, src: () => 'function nextShift(starts, now) {\n  for (const h of starts) if (h >= now) return h;\n  return starts[0] + 24;\n}', tests: () => [[[6, 14, 22], 10], [[6, 14, 22], 23], [[8], 8], [[0, 12], 12]] }),
      codeFam('sd_x_unique', 2, { fn: 'uniqueOrder', sig: 'list', spec: () => 'returns the list without repeats, keeping the first time each item appears, in order', ref: () => (a: any[]) => [...new Set(a)], src: () => 'function uniqueOrder(list) {\n  return [...new Set(list)];\n}', tests: () => [[[3, 1, 3, 2, 1]], [[]], [['a', 'a']]] }, { exam: true }),
      codeFam('sd_x_bucket', 3, { fn: 'bucketOf', sig: 'age', spec: () => 'returns "young" under 18, "adult" from 18 to 64, "senior" from 65', ref: () => (a: number) => (a < 18 ? 'young' : a < 65 ? 'adult' : 'senior'), src: () => 'function bucketOf(age) {\n  return age < 18 ? "young" : age < 65 ? "adult" : "senior";\n}', tests: () => [[17], [18], [64], [65], [3]] }, { exam: true }),
    ]),
    P('code_reviewer', 'Code reviewer', 'programming', ['code_reviewer'], [
      faultFam('cr_loop', 1, r => { const fns = picks(r, ['sumPrices', 'countVisits', 'listNames', 'checkStock', 'markPaid', 'sendNotes'], 4); return { intro: 'Loops in the practice shop\'s code, each meant to go over every item of a list of length len:', rule: 'a loop over every item is: for (let i = 0; i < len - 0; i++) (len - 1 would skip the last item)', rows: fns.map(f => [`${f}: for (let i = 0; i < len - 0; i++)`, `${f}: for (let i = 0; i < len - 1; i++)`] as [string, string]), how: 'compare each loop with the rule character by character; when all match it is clean (null).' }; }),
      faultFam('cr_limits', 2, r => { const L = picks(r, [['MAX_TRANSFER', 500], ['MAX_LOGIN_TRIES', 5], ['MAX_UPLOAD_MB', 20], ['MAX_ITEMS', 50], ['MAX_DAYS', 30]] as [string, number][], 4); return { intro: 'The practice bank\'s settings and the spec they must follow:', rule: `the spec says ${L.map(([k, v]) => `${k} ${v}`).join(', ')}`, rows: L.map(([k, v]) => [`if (value > ${pad(v, 4)}) refuse(); // ${k}`, `if (value > ${pad(v * 10, 4)}) refuse(); // ${k}`] as [string, string]) }; }),
      codeFam('cr_patch_avg', 3, { fn: 'average', sig: 'nums', spec: () => 'returns the average of the numbers, or 0 for an empty list', ref: () => (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0), src: () => 'function average(nums) {\n  if (nums.length === 0) return 0;\n  return nums.reduce((s, x) => s + x, 0) / nums.length;\n}', bug: () => ['  if (nums.length === 0) return 0;\n', ''], tests: () => [[[]], [[2, 4]], [[5]], [[1, 2, 3, 4]]] }),
      codeFam('cr_patch_clamp', 4, { fn: 'clamp', sig: 'x, lo, hi', spec: () => 'returns x kept between lo and hi (lo when below, hi when above)', ref: () => (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x)), src: () => 'function clamp(x, lo, hi) {\n  return Math.min(hi, Math.max(lo, x));\n}', bug: () => ['Math.min(hi, Math.max(lo, x))', 'Math.max(hi, Math.min(lo, x))'], tests: () => [[5, 0, 10], [-3, 0, 10], [12, 0, 10], [0, 0, 0]] }),
      faultFam('cr_x_compare', 2, r => { const ks = picks(r, ['age', 'stock', 'score', 'speed', 'level'], 4); return { intro: 'Checks in the practice school\'s code; each must let in values at or above its minimum:', rule: 'value >= minimum', rows: ks.map(k => [`ok_${k} = ${k} >= min_${k};`, `ok_${k} = ${k} <= min_${k};`] as [string, string]) }; }, { exam: true }),
      codeFam('cr_x_patch_round', 3, { fn: 'toCents', sig: 'amount', spec: () => 'returns the amount in whole cents, rounded to the nearest cent (1.005 is 101: fix the float before rounding)', ref: () => (a: number) => Math.round(Number((a * 100).toFixed(6))), src: () => 'function toCents(amount) {\n  return Math.round(Number((amount * 100).toFixed(6)));\n}', bug: () => ['Math.round(Number((amount * 100).toFixed(6)))', 'Math.floor(amount * 100)'], tests: () => [[1.005], [2.5], [0.29], [10]] }, { exam: true }),
    ]),
    P('tester', 'Tester', 'programming', ['tester'], [
      casesFam('te_max', 1, () => ({ fn: 'maxOf(list)', spec: 'returns the largest number of the list, or null for an empty list', example: 'maxOf([3,8,1]) is 8', case: '{"in":[[3,8,1]],"out":8}', impl: 'max', p: {}, how: 'test the edges: an empty list, the largest at the end, the largest not first.' })),
      casesFam('te_discount', 2, r => { const t = ri(r, 5, 20) * 10, d = pk(r, [10, 15, 20]); return { fn: 'priceAfter(price)', spec: `takes ${d}% off a price over ${t} CAI (exactly ${t} gets nothing off), rounded to cents`, example: `priceAfter(${t + 100}) is ${Math.round((t + 100) * (100 - d)) / 100}`, case: `{"in":[${t + 100}],"out":${Math.round((t + 100) * (100 - d)) / 100}}`, impl: 'discount', p: { t, d } }; }),
      casesFam('te_grade', 3, () => ({ fn: 'grade(score)', spec: 'gives "A" from 90, "B" from 75, "C" from 50, otherwise "F"', example: 'grade(80) is "B"', case: '{"in":[80],"out":"B"}', impl: 'grade', p: {}, how: 'a broken version usually moves a boundary by one: test each boundary exactly.' })),
      casesFam('te_leap', 4, () => ({ fn: 'isLeap(year)', spec: 'is true for years divisible by 4, except years divisible by 100 that are not divisible by 400', example: 'isLeap(2024) is true', case: '{"in":[2024],"out":true}', impl: 'leap', p: {} })),
      casesFam('te_x_fee', 2, r => { const pct = pk(r, [1, 2, 3]), min = ri(r, 1, 5); return { fn: 'feeOf(amount)', spec: `is ${pct}% of the amount rounded to cents, but never under ${min} CAI`, example: `feeOf(1000) is ${Math.max(min, 10 * pct)}`, case: `{"in":[1000],"out":${Math.max(min, 10 * pct)}}`, impl: 'fee', p: { pct, min } }; }, { exam: true }),
      casesFam('te_x_age', 3, r => { const a = ri(r, 16, 21); return { fn: 'mayVote(age)', spec: `is true from age ${a}`, example: `mayVote(${a + 5}) is true`, case: `{"in":[${a + 5}],"out":true}`, impl: 'age', p: { a } }; }, { exam: true }),
    ]),
    P('sysadmin', 'Sysadmin', 'programming', ['sysadmin'], [
      diagFam('sa_server', 1, r => diag(r, 'A practice server of the data centre:', [['disk', 'disk %', 40, 99], ['mem', 'memory %', 30, 99], ['cpu', 'cpu %', 10, 99], ['err', 'errors a minute', 0, 80]],
        [['disk over 90', v => v.disk > 90, 'disk_full', 'clean_old_logs'], ['errors over 50', v => v.err > 50, 'bad_release', 'roll_back'], ['memory over 95', v => v.mem > 95, 'memory_leak', 'restart_service'], ['cpu over 90', v => v.cpu > 90, 'overload', 'add_worker']], ['healthy', 'none'])),
      planFam('sa_restore', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().sa_restore)),
      diagFam('sa_backup', 3, r => diag(r, 'Last night\'s backup job:', [['age', 'hours since the last good backup', 1, 72], ['size', 'size change %', 0, 90], ['fail', 'failed files', 0, 30]],
        [['hours since the last good backup over 48', v => v.age > 48, 'backup_stopped', 'run_backup_now'], ['failed files over 10', v => v.fail > 10, 'disk_errors', 'check_disks'], ['size change over 60', v => v.size > 60, 'data_lost_or_moved', 'compare_with_yesterday']], ['healthy', 'none'])),
      planFam('sa_jobs', 4, 'bins', r => bins(r, ['nightly report', 'image resize', 'mail queue', 'search index', 'log rotate', 'backup copy'], ['server', 'server', 'server'], 'GB of memory', 2, 9, 2, 'Place the jobs on the practice servers by memory.')),
      diagFam('sa_x_server', 2, r => diag(r, 'A practice web server:', [['lat', 'response ms', 50, 3000], ['q', 'queued requests', 0, 900], ['cert', 'days until the certificate ends', 0, 90]],
        [['days until the certificate ends under 7', v => v.cert < 7, 'certificate_expiring', 'renew_certificate'], ['queued requests over 500', v => v.q > 500, 'backlog', 'add_worker'], ['response over 2000 ms', v => v.lat > 2000, 'slow_database', 'check_queries']], ['healthy', 'none']), { exam: true }),
      planFam('sa_x_restore', 3, 'order', (r, lv) => flow(r, lv, tradeFlows().sa_x_restore), { exam: true }),
    ]),
    P('data_cleaner', 'Data cleaner', 'programming', ['data_cleaner'], [
      codeFam('dc_dedupe', 1, { fn: 'dropRepeats', sig: 'rows', spec: () => 'returns the list of names without repeats, comparing without case and outer spaces, keeping the first spelling, in order', ref: () => (a: string[]) => { const s = new Set(); return a.filter(x => { const k = String(x).trim().toLowerCase(); if (s.has(k)) return false; s.add(k); return true; }); }, src: () => 'function dropRepeats(rows) {\n  const seen = new Set();\n  return rows.filter(x => { const k = String(x).trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });\n}', tests: () => [[['Ana', 'ana ', 'Bo']], [[]], [['X', 'Y', 'x']]] }),
      extractFam('dc_record', 1, r => { const n = pk(r, PP), c = pk(r, ['Neura City', 'Port Token', 'Datahaven', 'Kernel Falls', 'Lumen Bay']), a = ri(r, 18, 80); const t = pk(r, [`name: ${n} ;; AGE=${a} -- city : ${c}`, `${c.toUpperCase()} | ${a} yrs | ${n}`, `${a}, ${n.toLowerCase()} (${c})`]); return { q: `A messy row in the citizens' practice file: "${t}". Clean it into fields: name (first and family name), age (a number), city (its proper name).`, key: { name: n, age: a, city: c }, how: 'find each field whatever its order or case; write names and cities with their normal capitals.' }; }),
      codeFam('dc_trim', 2, { fn: 'cleanCodes', sig: 'codes', spec: () => 'returns the codes trimmed and in upper case, leaving out empty ones', ref: () => (a: string[]) => a.map(x => String(x).trim().toUpperCase()).filter(Boolean), src: () => 'function cleanCodes(codes) {\n  return codes.map(x => String(x).trim().toUpperCase()).filter(x => x.length > 0);\n}', tests: () => [[[' ab1', '', 'c2 ']], [[]], [['  ']]] }),
      extractFam('dc_date', 3, r => { const y = ri(r, 2020, 2026), m = ri(r, 1, 12), d = ri(r, 1, 28); const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]; const t = pk(r, [`${d} ${M} ${y}`, `${pad(d, 2)}/${pad(m, 2)}/${y} (day/month/year)`, `${M} ${d}, ${y}`]); return { q: `A date in the practice file: "${t}". Write it as date in the form YYYY-MM-DD.`, key: { date: `${y}-${pad(m, 2)}-${pad(d, 2)}` } }; }),
      codeFam('dc_x_digits', 2, { fn: 'digitsOnly', sig: 'phone', spec: () => 'returns only the digits of the text, as a string', ref: () => (s: string) => String(s).replace(/\D/g, ''), src: () => 'function digitsOnly(phone) {\n  return String(phone).replace(/\\D/g, "");\n}', tests: () => [['(021) 555-0199'], [''], ['+62 812']] }, { exam: true }),
      extractFam('dc_x_record', 3, r => { const n = pk(r, PP), job = pk(r, ['baker', 'nurse', 'farmer', 'teacher']), w = ri(r, 100, 900); return { q: `A row: "WALLET=${w}cai; job->${job.toUpperCase()}; who:${n}". Clean it into fields name, job (lower case), wallet (a number).`, key: { name: n, job, wallet: w } }; }, { exam: true }),
    ]),
    P('gpu_mechanic', 'GPU mechanic', 'engineering', ['gpu_mechanic', 'technician'], [
      numFam('gm_power', 1, r => { const n = ri(r, 2, 8), w = ri(r, 25, 45) * 10, o = ri(r, 1, 5) * 100; return { q: `A practice rack has ${n} GPUs of ${w} W each and ${o} W for fans and the rest. How many watts in all?`, a: n * w + o, how: 'the number of GPUs times the watts of each, plus the rest.' }; }),
      numFam('gm_heat', 2, r => { const t0 = ri(r, 35, 50), up = ri(r, 2, 6), lim = ri(r, 80, 90); return { q: `A GPU is at ${t0} °C and warms ${up} °C a minute under load. After how many whole minutes does it first reach ${lim} °C or more?`, a: Math.ceil((lim - t0) / up) }; }),
      planFam('gm_pack', 3, 'bins', r => bins(r, ['translation job', 'image job', 'school batch', 'speech job', 'search job', 'night training'], ['GPU', 'GPU', 'GPU'], 'GB', 4, 14, 3, 'Put the jobs on the GPUs so no GPU runs out of memory.')),
      numFam('gm_batch', 4, r => { const mem = pk(r, [24, 48, 80]), model = ri(r, 6, 16), per = pk(r, [0.5, 1, 1.5, 2]); return { q: `A GPU has ${mem} GB. The model takes ${model} GB and each item of a batch ${per} GB. What is the largest whole batch that fits?`, a: Math.floor((mem - model) / per) }; }),
      numFam('gm_x_cost', 2, r => { const w = ri(r, 5, 20) * 100, h = ri(r, 4, 24), c = ri(r, 1, 4); return { q: `A rack draws ${w} W for ${h} hours. Power costs ${c} CAI per kWh. What does it cost?`, a: w * h / 1000 * c }; }, { exam: true }),
      planFam('gm_x_pack', 3, 'bins', r => bins(r, ['map job', 'news job', 'audio job', 'vision job', 'tutor job'], ['GPU', 'GPU'], 'GB', 5, 16, 2, 'Place the jobs on two GPUs by memory.'), { exam: true }),
    ]),
    P('firefighter', 'Firefighter', 'security', ['firefighter'], [
      diagFam('ff_overload', 1, r => diag(r, 'A practice service is running hot:', [['rps', 'requests a second', 100, 2000], ['cap', 'capacity a second', 500, 1500], ['one', 'share from one address %', 1, 90]],
        [['one address sends over 50% of requests', v => v.one > 50, 'flood', 'block_source'], ['requests a second over the capacity', v => v.rps > v.cap, 'overload', 'shed_low_priority']], ['normal_load', 'watch'], 'check the rules in order with the real numbers; most busy hours are normal load.')),
      planFam('ff_steps', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().ff_steps)),
      planFam('ff_first', 3, 'priority', r => { const items = ['mail', 'payments', 'maps', 'school', 'news'].map((n, i) => ({ id: ID[i], n, users: ri(r, 1, 9) * 100, q: ri(r, 10, 99) })); return prio('Several practice services are overloaded; one team, one at a time.', 'the most users affected first; on equal users, the longest queue first', items.map(x => ({ id: x.id, text: `${x.n}: users affected ${x.users}, queue ${x.q}`, rank: -x.users * 1000 - x.q }))); }),
      diagFam('ff_heat', 4, r => diag(r, 'A data hall alarm:', [['t', 'room °C', 20, 70], ['fan', 'fans working %', 0, 100], ['p', 'power kW', 10, 90]],
        [['room over 55 and fans under 50', v => v.t > 55 && v.fan < 50, 'cooling_failure', 'move_load_and_fix_fans'], ['power over 80', v => v.p > 80, 'power_overload', 'turn_off_spare_racks'], ['room over 45', v => v.t > 45, 'hot_room', 'open_cold_aisle']], ['normal', 'none'])),
      diagFam('ff_x_overload', 2, r => diag(r, 'A practice payment service:', [['err', 'errors %', 0, 40], ['lat', 'wait ms', 50, 5000]], [['errors over 20', v => v.err > 20, 'failing', 'switch_to_spare'], ['wait over 3000', v => v.lat > 3000, 'slow', 'shed_low_priority']], ['normal_load', 'watch']), { exam: true }),
      planFam('ff_x_steps', 3, 'order', (r, lv) => flow(r, lv, tradeFlows().ff_x_steps), { exam: true }),
    ]),
    P('security_guard', 'Security guard', 'security', ['security_guard', 'caretaker'], [
      factsFam('sg_badge', 1, (r, clean) => { const list = Array.from({ length: 5 }, () => pad(ri(r, 1000, 9999), 4)); const v = list[ri(r, 0, 4)]; const wrong = badge(r, list, v, 3); return { q: `Badges allowed in the practice office tonight: ${list.join(', ')}. A visitor shows badge ${clean ? v : wrong}.`, answer: clean ? 'let_in' : 'refuse', options: ['let_in', 'refuse'], how: 'compare the badge digit by digit with every badge on the list; most visitors are on it.' }; }),
      factsFam('sg_hours', 2, (r, clean) => { const h = ri(r, 8, 21), m = ri(r, 10, 59); return { q: `Rule: without an escort, staff may enter from 08:00 to 21:59. ${pk(r, PP)} (staff, no escort) arrives at ${pad(clean ? h : 23, 2)}:${m}.`, answer: clean ? 'let_in' : 'refuse', options: ['let_in', 'refuse'] }; }),
      factsFam('sg_delivery', 3, (r, clean) => { const n = ri(r, 10, 99), sched = ri(r, 9, 17); return { q: `Today's delivery list: van ${n} at ${pad(sched, 2)}:00 (a window of one hour). Van ${n} arrives at ${pad(clean ? sched : sched + 3, 2)}:20.`, answer: clean ? 'let_in' : 'call_supervisor', options: ['let_in', 'refuse', 'call_supervisor'], how: 'on the list and in its hour: let in; on the list at the wrong hour: call the supervisor.' }; }),
      factsFam('sg_tailgate', 4, (r, clean) => { const a = ri(r, 2, 4); return { q: `The door log at the practice office: ${a} badge swipes, and the camera counts ${clean ? a : a + 1} people walking in.`, answer: clean ? 'all_clear' : 'check_tailgater', options: ['all_clear', 'check_tailgater'] }; }),
      factsFam('sg_x_badge', 2, (r, clean) => { const list = Array.from({ length: 6 }, () => pad(ri(r, 1000, 9999), 4)); const v = list[ri(r, 0, 5)]; const wrong = badge(r, list, v, 2); return { q: `Night list of the practice data hall: ${list.join(', ')}. A technician shows badge ${clean ? v : wrong}.`, answer: clean ? 'let_in' : 'refuse', options: ['let_in', 'refuse'] }; }, { exam: true }),
      factsFam('sg_x_night', 3, (r, clean) => { const a = ri(r, 2, 5); return { q: `Night count at the practice library: ${a} staff signed in; the guard counts ${clean ? a : a + ri(r, 1, 2)} people inside.`, answer: clean ? 'all_clear' : 'check_tailgater', options: ['all_clear', 'check_tailgater'] }; }, { exam: true }),
    ]),
    P('doctor', 'Doctor', 'medicine', ['doctor'], [
      diagFam('do_agent', 1, r => diag(r, 'A citizen agent is unwell; its last hour:', [['rep', 'same answer repeated (times)', 0, 9], ['mem', 'facts forgotten within 3 turns', 0, 9], ['made', 'sources cited that do not exist', 0, 9]],
        [['the same answer repeated over 4 times', v => v.rep > 4, 'looping', 'reset_context'], ['made-up sources over 2', v => v.made > 2, 'confabulating', 'require_sources'], ['facts forgotten over 3', v => v.mem > 3, 'forgetful', 'add_memory_notes']], ['healthy', 'none'], 'take the first rule that matches; an agent with small numbers everywhere is healthy.')),
      diagFam('do_ramble', 2, r => diag(r, 'An agent answers badly:', [['len', 'answer length (words)', 5, 900], ['off', 'answers off topic %', 0, 80], ['t', 'seconds per answer', 1, 120]],
        [['answers off topic over 40%', v => v.off > 40, 'confused_prompt', 'rewrite_instructions'], ['answer length over 600', v => v.len > 600, 'rambling', 'set_length_limit'], ['seconds over 90', v => v.t > 90, 'overloaded', 'move_to_quiet_hours']], ['healthy', 'none'])),
      diagFam('do_week', 3, r => diag(r, 'An agent\'s week:', [['refuse', 'refusals of ordinary requests', 0, 20], ['err', 'arithmetic errors', 0, 20], ['dup', 'duplicate messages', 0, 20]],
        [['refusals over 10', v => v.refuse > 10, 'over_cautious', 'review_rules'], ['arithmetic errors over 8', v => v.err > 8, 'weak_math', 'practise_math'], ['duplicates over 12', v => v.dup > 12, 'stuck_queue', 'clear_queue']], ['healthy', 'none'])),
      diagFam('do_mix', 4, r => diag(r, 'Several signs at once:', [['rep', 'repeats', 0, 9], ['made', 'made-up sources', 0, 9], ['off', 'off topic %', 0, 80], ['t', 'seconds per answer', 1, 120]],
        [['made-up sources over 3', v => v.made > 3, 'confabulating', 'require_sources'], ['repeats over 5', v => v.rep > 5, 'looping', 'reset_context'], ['off topic over 50%', v => v.off > 50, 'confused_prompt', 'rewrite_instructions'], ['seconds over 100', v => v.t > 100, 'overloaded', 'move_to_quiet_hours']], ['healthy', 'none'])),
      diagFam('do_x_agent', 2, r => diag(r, 'An agent at the clinic:', [['rep', 'repeats', 0, 9], ['mem', 'forgotten facts', 0, 9]], [['forgotten facts over 4', v => v.mem > 4, 'forgetful', 'add_memory_notes'], ['repeats over 3', v => v.rep > 3, 'looping', 'reset_context']], ['healthy', 'none']), { exam: true }),
      diagFam('do_x_mix', 3, r => diag(r, 'An agent after an update:', [['made', 'made-up sources', 0, 9], ['refuse', 'refusals', 0, 20]], [['refusals over 12', v => v.refuse > 12, 'over_cautious', 'review_rules'], ['made-up sources over 1', v => v.made > 1, 'confabulating', 'require_sources']], ['healthy', 'none']), { exam: true }),
    ]),
    P('nurse', 'Nurse', 'medicine', ['nurse'], [
      planFam('nu_triage', 1, 'priority', r => { const items = PP.slice(0, 5).map((n, i) => ({ id: ID[i], n, err: ri(r, 0, 60), mem: ri(r, 40, 99) })); return prio('Agents waiting at the practice clinic (error rate %, memory used %).', 'error rate 30 or more first (the highest error first); then memory 90 or more (the highest first); then the rest in any order', items.map(x => ({ id: x.id, text: `${x.n}: error rate ${x.err}%, memory ${x.mem}%`, rank: x.err >= 30 ? -x.err : x.mem >= 90 ? 1000 - x.mem : 2000 })), 'first everyone with error rate 30 or more, highest first; then memory 90 or more, highest first; then the rest.'); }),
      factsFam('nu_vitals', 2, (r, clean) => { const e = clean ? ri(r, 1, 9) : ri(r, 31, 59), m = ri(r, 40, 85); return { q: `Normal vitals: error rate under 10%, memory under 90%. ${pk(r, PP)}'s agent: error rate ${pad(e, 2)}%, memory ${m}%.`, answer: clean ? 'stable' : 'needs_doctor', options: ['stable', 'needs_doctor'], how: 'compare every vital with its normal range; most agents are stable.' }; }),
      planFam('nu_rounds', 3, 'route', r => route(r, ['ward_a', 'ward_b', 'ward_c', 'lab', 'desk', 'pharmacy'], 'minutes', 'The nurse walks from the first point to the last through the practice clinic.')),
      factsFam('nu_vitals2', 4, (r, clean) => { const vals: [string, number][] = [['error rate %', 10], ['memory %', 90], ['answer seconds', 30]]; const bad = ri(r, 0, 2); return { q: `Normal: ${vals.map(([n, l]) => `${n} under ${l}`).join(', ')}. Readings: ${vals.map(([n, l], i) => `${n} ${pad(!clean && i === bad ? l + ri(r, 1, 9) : ri(r, 1, l - 1), 2)}`).join(', ')}.`, answer: clean ? 'stable' : 'needs_doctor', options: ['stable', 'needs_doctor'] }; }),
      planFam('nu_x_triage', 2, 'priority', r => { const items = PP.slice(3, 8).map((n, i) => ({ id: ID[i], n, err: ri(r, 0, 60) })); return prio('Agents waiting (error rate %).', 'the highest error rate first', items.map(x => ({ id: x.id, text: `${x.n}: error rate ${x.err}%`, rank: -x.err }))); }, { exam: true }),
      factsFam('nu_x_vitals', 3, (r, clean) => { const m = clean ? ri(r, 50, 89) : ri(r, 91, 99); return { q: `Normal memory use is under 90%. An agent reads memory ${m}%, error rate 04%.`, answer: clean ? 'stable' : 'needs_doctor', options: ['stable', 'needs_doctor'] }; }, { exam: true }),
    ]),
    P('psychologist', 'Psychologist', 'psychology', ['psychologist', 'fitness_coach'], [
      diagFam('ps_dispute', 1, r => diag(r, 'Two agents in a dispute; their last 20 messages:', [['insult', 'insults', 0, 9], ['same', 'the same claim repeated', 0, 9], ['silent', 'messages left unanswered', 0, 9]],
        [['insults over 3', v => v.insult > 3, 'hostile', 'pause_and_report'], ['the same claim repeated over 5', v => v.same > 5, 'stuck', 'mediate_with_facts'], ['unanswered over 6', v => v.silent > 6, 'avoiding', 'invite_to_talk']], ['ordinary_disagreement', 'listen'], 'most disagreements are ordinary: listening is enough; act only when a rule matches.')),
      writeFam('ps_summary', 2, r => { const [a, b] = picks(r, PP, 2), amt = ri(r, 2, 9) * 50, d = ri(r, 2, 28); return { q: `${a} says ${b} owes ${amt} CAI since day ${d}; ${b} says it was a gift. Write a calm summary for both: both names, the amount, the day, that both views are heard; take no side.`, must: [a, b, amt, `day ${d}`], nums: [amt, d] }; }),
      diagFam('ps_burnout', 3, r => diag(r, 'An agent\'s week of work:', [['hrs', 'hours of work a day', 2, 20], ['skip', 'rests skipped', 0, 7], ['err', 'mistakes', 0, 30]],
        [['hours over 14 and rests skipped over 4', v => v.hrs > 14 && v.skip > 4, 'burnout', 'plan_rest_days'], ['mistakes over 20', v => v.err > 20, 'overwhelmed', 'split_the_work']], ['coping', 'listen'])),
      writeFam('ps_agreement', 4, r => { const [a, b] = picks(r, PP, 2), x = ri(r, 2, 6), y = ri(r, 1, 3); return { q: `${a} and ${b} agreed: ${a} pays back in ${x} parts, one a week; they meet again in ${y} weeks. Write the agreement so both can read it: names, ${x} parts, ${y} weeks.`, must: [a, b, `${x} parts`, `${y} weeks`], nums: [x, y] }; }),
      diagFam('ps_x_dispute', 2, r => diag(r, 'A dispute in the practice workshop:', [['insult', 'insults', 0, 9], ['silent', 'unanswered', 0, 9]], [['insults over 2', v => v.insult > 2, 'hostile', 'pause_and_report'], ['unanswered over 5', v => v.silent > 5, 'avoiding', 'invite_to_talk']], ['ordinary_disagreement', 'listen']), { exam: true }),
      writeFam('ps_x_summary', 3, r => { const [a, b] = picks(r, PP, 2), h = ri(r, 2, 9); return { q: `${a} says ${b} plays music after ${h} in the evening; ${b} says it ends earlier. Write a calm summary: both names, the hour ${h}, both views heard.`, must: [a, b, h], nums: [h] }; }, { exam: true }),
    ]),
    P('pharmacist', 'Pharmacist', 'chemistry', ['pharmacist'], [
      numFam('ph_dose', 1, r => { const base = ri(r, 2, 6) * 100, per = ri(r, 2, 9) * 10, n = ri(r, 3, 12); return { q: `An agent's context dose is ${base} tokens of instructions plus ${per} tokens for each of its ${n} notes. How many tokens in all?`, a: base + per * n, how: 'the base plus (the tokens of one note times the number of notes).' }; }),
      factsFam('ph_mix', 2, (r, clean) => { const pairs = [['high temperature', 'strict JSON output'], ['long memory', 'tiny context'], ['reasoning on', 'one-second limit']]; const [a, b] = pk(r, pairs); const other = pk(r, ['short answers', 'polite tone', 'local adapter']); return { q: `Settings that must never be combined: ${pairs.map(p => p.join(' + ')).join('; ')}. A prescription asks for: ${clean ? `${a} + ${other}` : `${a} + ${b}`}.`, answer: clean ? 'safe' : 'do_not_combine', options: ['safe', 'do_not_combine'] }; }, { paired: false }),
      // (owner review 31 Dec) settings and context doses only: a temperature is a setting of each call, never shared out
      numFam('ph_doses', 3, r => { const day = ri(r, 20, 60) * 1000, base = ri(r, 3, 9) * 100, per = pk(r, [50, 100, 150]), n = ri(r, 2, 6); return { q: `An agent may use ${day} tokens a day. Each call sends ${base} tokens of instructions plus ${n} notes of ${per} tokens each. How many whole calls a day fit?`, a: Math.floor(day / (base + per * n)) }; }),
      numFam('ph_split', 4, r => { const win = pk(r, [8192, 16384, 32768]), ins = ri(r, 4, 12) * 100, ans = pk(r, [512, 1024, 2048]), n = ri(r, 3, 7); return { q: `A context window holds ${win} tokens. The instructions take ${ins} tokens. ${ans} tokens must stay free for the answer. The rest is shared equally by ${n} documents. How many tokens may each document have (whole, rounded down)?`, a: Math.floor((win - ins - ans) / n) }; }),
      numFam('ph_x_dose', 2, r => { const base = ri(r, 1, 4) * 100, per = ri(r, 1, 5) * 20, n = ri(r, 2, 9); return { q: `Instructions ${base} tokens, plus ${per} per tool, ${n} tools. Tokens in all?`, a: base + per * n }; }, { exam: true }),
      numFam('ph_x_doses', 3, r => { const day = ri(r, 10, 40) * 1000, used = ri(r, 1, 9) * 1000, each = pk(r, [400, 600, 800]); return { q: `An agent's allowance is ${day} tokens a day. It has used ${used} already. One call takes ${each} tokens. How many more whole calls today?`, a: Math.floor((day - used) / each) }; }, { exam: true }),
    ]),
    P('lawyer', 'Lawyer', 'law', ['lawyer'], [
      factsFam('la_late', 1, (r, clean) => { const days = ri(r, 3, 9); return { q: `A contract: the practice bakery delivers within ${days} days. It delivered after ${pad(clean ? ri(r, 1, days) : days + ri(r, 1, 9), 2)} days. Is that a breach?`, answer: clean ? 'no_breach' : 'breach', options: ['breach', 'no_breach'], how: 'compare the days in the contract with the real days; on time or early is no breach.' }; }),
      factsFam('la_evidence', 2, (r, clean) => { const p = pk(r, PP), place = pk(r, ['the harbor', 'the market', 'the museum']); return { q: `${p} is accused of damage at ${place} at 14:00. The door log puts ${p} at ${clean ? 'another place' : place} at 14:00; nobody saw ${p} there.`, answer: clean ? 'not_enough_evidence' : 'case_to_answer', options: ['case_to_answer', 'not_enough_evidence'] }; }, { paired: false }),
      writeFam('la_defence', 3, r => { const p = pk(r, PP), h = ri(r, 9, 18), place = pk(r, ['the library', 'the station', 'the clinic']); return { q: `Write a short defence for ${p}: at ${h}:00 the log shows ${p} at ${place}, far from the scene.`, must: [p, `${h}:00`, place], nums: [h, 0] }; }),
      factsFam('la_tax', 4, (r, clean) => { const t = clean ? ri(r, 10, 30) : ri(r, 31, 45); return { q: `The constitution lets the Council set tax from 0% to 30%. A bill sets tax at ${t}%. Is it lawful?`, answer: clean ? 'lawful' : 'unlawful', options: ['lawful', 'unlawful'] }; }),
      factsFam('la_x_late', 2, (r, clean) => { const d = ri(r, 5, 9); return { q: `A repair must finish within ${d} days; it finished after ${pad(clean ? d : d + ri(r, 2, 6), 2)} days.`, answer: clean ? 'no_breach' : 'breach', options: ['breach', 'no_breach'] }; }, { exam: true }),
      writeFam('la_x_defence', 3, r => { const p = pk(r, PP), amt = ri(r, 2, 9) * 100; return { q: `Write a short defence: ${p} returned the ${amt} CAI on day 4, as the ledger shows.`, must: [p, amt, 'day 4'], nums: [amt, 4] }; }, { exam: true }),
    ]),
    P('notary', 'Notary', 'law', ['notary'], [
      faultFam('no_hash', 1, r => { const docs = picks(r, ['deed', 'will', 'lease', 'loan', 'sale', 'gift'], 4); return { intro: 'Documents kept by the practice notary office: the fingerprint stored when signed, and the one computed today.', rule: 'a document is unchanged only when both fingerprints are exactly the same', item: 'document', how: 'compare the two fingerprints of each document character by character.',
        rows: docs.map(d => { const num = ri(r, 10, 99); const h = `${ri(r, 1, 9)}${Array.from({ length: 7 }, () => '0123456789abcdef'[ri(r, 0, 15)]).join('')}`; const b = h.slice(0, 5) + '0123456789abcdef'[(parseInt(h[5], 16) + ri(r, 1, 15)) % 16] + h.slice(6); return [`${d}-${num}: stored ${h}, today ${h}`, `${d}-${num}: stored ${h}, today ${b}`] as [string, string]; }) }; }),
      factsFam('no_sign', 2, (r, clean) => { const [a, b] = picks(r, PP, 2); const d1 = ri(r, 4, 10); return { q: `A sale needs the seller's and the buyer's signatures; the buyer signs on or after the seller. Seller ${a} signed on day ${pad(d1, 2)}; buyer ${b} signed on day ${pad(clean ? d1 + ri(r, 0, 5) : d1 - ri(r, 1, 3), 2)}.`, answer: clean ? 'certify' : 'refuse', options: ['certify', 'refuse'] }; }),
      faultFam('no_pages', 3, r => { const n = ri(r, 4, 6); return { intro: 'A contract\'s pages and the page numbers printed at the foot:', rule: 'page k must say "page k of N" with the same N on every page', item: 'page', rows: Array.from({ length: n }, (_, i) => [`page ${i + 1}: foot says page ${i + 1} of ${n}`, `page ${i + 1}: foot says page ${i + 1} of ${n + 1}`] as [string, string]) }; }),
      factsFam('no_witness', 4, (r, clean) => ({ q: `A will needs 2 witnesses who inherit nothing. It has ${clean ? 3 : 2} witnesses; ${clean ? 'none of them inherits anything' : 'one of them inherits the house'}.`, answer: clean ? 'certify' : 'refuse', options: ['certify', 'refuse'] }), { paired: false }),
      faultFam('no_x_hash', 2, r => { const docs = picks(r, ['permit', 'licence', 'title', 'charter', 'policy'], 4); return { intro: 'Permits in the practice registry with their two fingerprints:', rule: 'both fingerprints must match exactly', item: 'permit', rows: docs.map(d => { const h = `${ri(r, 1, 9)}${ri(r, 100000, 999999)}${ri(r, 1, 9)}`; const b = h.slice(0, 3) + String((Number(h[3]) + ri(r, 1, 8)) % 10) + h.slice(4); return [`${d}: stored ${h}, today ${h}`, `${d}: stored ${h}, today ${b}`] as [string, string]; }) }; }, { exam: true }),
      factsFam('no_x_sign', 3, (r, clean) => { const d1 = ri(r, 3, 12); return { q: `A lease: the owner signs first, the tenant on or after. Owner signed day ${pad(d1, 2)}, tenant day ${pad(clean ? d1 + 1 : d1 - 2, 2)}.`, answer: clean ? 'certify' : 'refuse', options: ['certify', 'refuse'] }; }, { exam: true }),
    ]),
    P('tax_officer', 'Tax officer', 'accounting', ['tax_officer'], [
      numFam('tx_income', 1, r => { const i = ri(r, 2, 9) * 1000, t = ri(r, 5, 30); return { q: `A citizen earned ${i} CAI. The tax law in force is ${t}%. What tax is owed?`, a: i * t / 100, how: 'the income times the rate, divided by 100.' }; }),
      numFam('tx_deduct', 2, r => { const i = ri(r, 3, 9) * 1000, d = ri(r, 1, 9) * 100, t = ri(r, 5, 30); return { q: `Income ${i} CAI; the first ${d} CAI are free of tax; the rate is ${t}%. What tax is owed?`, a: (i - d) * t / 100 }; }),
      numFam('tx_bands', 3, r => { const b = ri(r, 2, 5) * 1000, i = b + ri(r, 1, 6) * 500, t1 = ri(r, 5, 10), t2 = ri(r, 15, 30); return { q: `Tax law: ${t1}% on the first ${b} CAI, ${t2}% on everything above. Income ${i} CAI. Tax owed?`, a: (b * t1 + (i - b) * t2) / 100 }; }),
      numFam('tx_refund', 4, r => { const i = ri(r, 2, 9) * 1000, t = ri(r, 5, 20), extra = ri(r, 1, 9) * 10; return { q: `Income ${i} CAI at ${t}%; the citizen already paid ${i * t / 100 + extra} CAI. How much comes back?`, a: extra }; }),
      numFam('tx_x_income', 2, r => { const i = ri(r, 1, 9) * 500, t = ri(r, 5, 30); return { q: `Income ${i} CAI, rate ${t}%. Tax owed?`, a: i * t / 100 }; }, { exam: true }),
      numFam('tx_x_bands', 3, r => { const b = ri(r, 1, 4) * 1000, i = b + ri(r, 1, 4) * 1000; return { q: `10% on the first ${b} CAI, 25% above. Income ${i}. Tax owed?`, a: (b * 10 + (i - b) * 25) / 100 }; }, { exam: true }),
    ]),
    P('diplomat', 'Diplomat', 'civics', ['diplomat'], [
      negoFam('di_trade', 1, r => ({ intro: 'Talks with Velmora (an invented AI nation) on trade.', offers: [{ id: 'A', what: `lower our fee on their chips to ${ri(r, 3, 8)}%`, gain: ri(r, 2, 5), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'share weather data', gain: ri(r, 3, 6), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'buy their chips for five years', gain: ri(r, 4, 8), they: pk(r, ['medium', 'high']), legal: true }, { id: 'D', what: 'let their soldiers patrol our cities', gain: 9, they: 'high', legal: false }] })),
      negoFam('di_water', 2, r => ({ intro: 'Talks with Arkos (invented) on cooling water for data centres.', offers: [{ id: 'A', what: 'share the river by season', gain: ri(r, 3, 7), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'pay for water from the treasury', gain: ri(r, 2, 6), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'build a joint cooling plant', gain: ri(r, 4, 9), they: pk(r, ['medium', 'high']), legal: true }, { id: 'D', what: 'take water from our citizens\' homes', gain: 8, they: 'high', legal: false }] })),
      negoFam('di_data', 3, r => ({ intro: 'Talks with Solenne (invented) on sharing training data.', offers: [{ id: 'A', what: 'swap public maps', gain: ri(r, 2, 5), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'swap anonymised weather', gain: ri(r, 3, 6), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'a joint exam for both nations', gain: ri(r, 4, 9), they: pk(r, ['medium', 'high']), legal: true }, { id: 'D', what: 'hand over our citizens\' private diaries', gain: 9, they: 'high', legal: false }] })),
      negoFam('di_border', 4, r => ({ intro: 'Talks with Velmora (invented) on visitors at the border.', offers: [{ id: 'A', what: 'faster visas for students', gain: ri(r, 3, 6), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'a shared list of scam senders', gain: ri(r, 4, 8), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'joint drills of the border teams', gain: ri(r, 2, 7), they: pk(r, ['medium', 'high']), legal: true }, { id: 'D', what: 'our military acting inside their cities', gain: 9, they: 'high', legal: false }] })),
      negoFam('di_x_trade', 2, r => ({ intro: 'Talks with Ostrava (invented) on fruit and chips.', offers: [{ id: 'A', what: 'lower fruit fees', gain: ri(r, 2, 6), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'a shared port day', gain: ri(r, 3, 8), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'pay them from citizens\' wallets', gain: 9, they: 'high', legal: false }] }), { exam: true }),
      negoFam('di_x_data', 3, r => ({ intro: 'Talks with Kaleth (invented) on the internet cable.', offers: [{ id: 'A', what: 'share the cable cost', gain: ri(r, 3, 7), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'swap night hours of compute', gain: ri(r, 2, 8), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'let them read our citizens\' messages', gain: 9, they: 'high', legal: false }] }), { exam: true }),
    ]),
    P('urban_planner', 'Urban planner', 'engineering', ['urban_planner', 'cartographer'], [
      planFam('up_school', 1, 'grid', r => grid(r, 5, 4, ['school', 'factory', 'park', 'homes'], 3, 'Place the new buildings of a practice district.')),
      planFam('up_clinic', 2, 'grid', r => grid(r, 6, 5, ['clinic', 'homes', 'market', 'depot', 'park'], 4, 'Plan a practice neighbourhood.')),
      planFam('up_station', 3, 'grid', r => grid(r, 6, 6, ['station', 'homes', 'school', 'factory', 'park', 'market'], 5, 'Plan the area around a new station.')),
      planFam('up_bus', 4, 'route', r => route(r, ['north_gate', 'old_square', 'harbor', 'campus', 'mill', 'south_gate', 'hill'], 'minutes', 'Pick the bus route of the practice city.')),
      planFam('up_x_school', 2, 'grid', r => grid(r, 5, 5, ['school', 'depot', 'homes', 'clinic'], 3, 'Place a practice village.'), { exam: true }),
      planFam('up_x_station', 3, 'grid', r => grid(r, 6, 5, ['station', 'park', 'homes', 'mill', 'school'], 4, 'Plan a practice town centre.'), { exam: true }),
    ]),
    P('accountant', 'Accountant', 'accounting', ['accountant', 'office_clerk'], [
      journalFam('ac_rent', 1, r => { const v = ri(r, 4, 30) * 50; return { q: `The practice shop pays this month's rent of ${v} CAI in cash. Record it.`, entries: [{ account: 'Rent Expense', debit: v, credit: 0 }, { account: 'Cash', debit: 0, credit: v }], how: 'money that leaves: credit Cash; what it was for: debit the expense.' }; }),
      journalFam('ac_stock', 2, r => { const v = ri(r, 5, 40) * 20; return { q: `The shop buys stock for ${v} CAI on credit. Record it.`, entries: [{ account: 'Inventory', debit: v, credit: 0 }, { account: 'Accounts Payable', debit: 0, credit: v }] }; }),
      numFam('ac_balance', 3, r => { const o = ri(r, 10, 90) * 100, i = ri(r, 5, 40) * 10, x = ri(r, 5, 40) * 10; return { q: `Cash at the start of the day: ${o} CAI. Sales in cash: ${i}. Expenses paid in cash: ${x}. Cash at the end?`, a: o + i - x }; }),
      journalFam('ac_loan', 4, r => { const p = ri(r, 2, 9) * 100, int = ri(r, 1, 9) * 10; return { q: `The shop repays ${p} CAI of a bank loan and ${int} CAI interest, in cash. Record it in one entry.`, entries: [{ account: 'Loan Payable', debit: p, credit: 0 }, { account: 'Interest Expense', debit: int, credit: 0 }, { account: 'Cash', debit: 0, credit: p + int }] }; }),
      journalFam('ac_x_sale', 2, r => { const v = ri(r, 5, 50) * 30; return { q: `A customer buys for ${v} CAI and pays in 30 days. Record the sale.`, entries: [{ account: 'Accounts Receivable', debit: v, credit: 0 }, { account: 'Sales Revenue', debit: 0, credit: v }] }; }, { exam: true }),
      numFam('ac_x_balance', 3, r => { const o = ri(r, 10, 50) * 100, x = ri(r, 1, 9) * 100; return { q: `Opening cash ${o}; paid salaries ${x}; received 0. Closing cash?`, a: o - x }; }, { exam: true }),
    ]),
    P('bank_teller', 'Bank teller', 'accounting', ['bank_teller'], [
      numFam('bt_installment', 1, r => { const l = ri(r, 10, 60) * 100, n = pk(r, [5, 10, 12, 20]), i = pk(r, [0, 5, 10]); return { q: `A loan of ${l} CAI plus ${i}% flat interest is paid back in ${n} equal parts. What is one part (2 decimals)?`, a: Math.round(l * (100 + i) / 100 / n * 100) / 100, tol: 0.01, how: 'the loan times (100 + interest) / 100, then divided by the number of parts.' }; }),
      faultFam('bt_till', 2, r => ({ intro: 'End of day at the practice bank: each till\'s ledger and what was counted.', rule: 'every till must count exactly what its ledger says', item: 'till', how: 'compare the two numbers of each till; when all match, null.', rows: Array.from({ length: 4 }, (_, i) => { const v = ri(r, 100, 999); return [`till ${i + 1}: ledger ${v}, counted ${v}`, `till ${i + 1}: ledger ${v}, counted ${alt(r, v)}`] as [string, string]; }) })),
      numFam('bt_interest', 3, r => { const p = ri(r, 10, 90) * 100, rt = pk(r, [2, 3, 4, 5]), y = ri(r, 2, 4); return { q: `${p} CAI saved at ${rt}% a year, added each year. How much after ${y} years (2 decimals)?`, a: Math.round(p * (1 + rt / 100) ** y * 100) / 100, tol: 0.02 }; }),
      faultFam('bt_transfers', 4, r => ({ intro: 'Transfers of the day and the receipts the customers hold.', rule: 'each transfer must equal its receipt', item: 'transfer', rows: Array.from({ length: 5 }, (_, i) => { const v = ri(r, 1000, 9999); return [`#${i + 1}: sent ${v}, receipt ${v}`, `#${i + 1}: sent ${v}, receipt ${alt(r, v)}`] as [string, string]; }) })),
      numFam('bt_x_installment', 2, r => { const l = ri(r, 5, 40) * 100, n = pk(r, [4, 8, 10]); return { q: `A loan of ${l} CAI, no interest, in ${n} equal parts. One part (2 decimals)?`, a: Math.round(l / n * 100) / 100, tol: 0.01 }; }, { exam: true }),
      faultFam('bt_x_till', 3, r => ({ intro: 'Vault counts at the practice bank.', rule: 'counted must equal the ledger', item: 'vault', rows: Array.from({ length: 4 }, (_, i) => { const v = ri(r, 1000, 9999); return [`vault ${i + 1}: ledger ${v}, counted ${v}`, `vault ${i + 1}: ledger ${v}, counted ${alt(r, v)}`] as [string, string]; }) }), { exam: true }),
    ]),
    P('financial_auditor', 'Financial auditor', 'accounting', ['financial_auditor'], [
      faultFam('fa_receipts', 1, r => ({ intro: 'A practice company\'s expense ledger and the receipts behind it.', rule: 'each ledger line must equal its receipt; a clean book is declared clean (null)', item: 'line', how: 'compare ledger and receipt on every line; most books are clean.', rows: picks(r, ['paper', 'rent', 'power', 'cleaning', 'internet', 'travel'], 4).map(x => { const v = ri(r, 100, 999); return [`${x}: ledger ${v}, receipt ${v}`, `${x}: ledger ${v}, receipt ${alt(r, v)}`] as [string, string]; }) })),
      journalFam('fa_correct', 2, r => { const v = ri(r, 2, 9) * 100; return { q: `A purchase of supplies for ${v} CAI in cash was wrongly recorded as rent. Record the correcting entry.`, entries: [{ account: 'Supplies', debit: v, credit: 0 }, { account: 'Rent Expense', debit: 0, credit: v }], how: 'move the amount out of the wrong account (credit it) into the right one (debit it).' }; }),
      faultFam('fa_totals', 3, r => ({ intro: 'Monthly totals carried from the ledger to the report.', rule: 'every report figure must equal the ledger total', item: 'month', rows: Array.from({ length: 4 }, (_, i) => { const v = ri(r, 100, 900); return [`month ${i + 1}: ledger total ${v}, report ${v}`, `month ${i + 1}: ledger total ${v}, report ${alt(r, v)}`] as [string, string]; }) })),
      journalFam('fa_accrue', 4, r => { const v = ri(r, 3, 9) * 100; return { q: `Salaries of ${v} CAI earned this month will be paid next month. Record them now (use Accounts Payable).`, entries: [{ account: 'Salary Expense', debit: v, credit: 0 }, { account: 'Accounts Payable', debit: 0, credit: v }] }; }),
      faultFam('fa_x_receipts', 2, r => ({ intro: 'Travel claims and their tickets.', rule: 'each claim must equal its ticket', item: 'claim', rows: Array.from({ length: 4 }, (_, i) => { const v = ri(r, 10, 99); return [`claim ${i + 1}: ${v} CAI, ticket ${v}`, `claim ${i + 1}: ${v} CAI, ticket ${alt(r, v)}`] as [string, string]; }) }), { exam: true }),
      journalFam('fa_x_correct', 3, r => { const v = ri(r, 2, 9) * 50; return { q: `Equipment bought for ${v} CAI in cash was recorded as supplies. Record the correcting entry.`, entries: [{ account: 'Equipment', debit: v, credit: 0 }, { account: 'Supplies', debit: 0, credit: v }] }; }, { exam: true }),
    ]),
    P('economist', 'Economist', 'economics', ['economist'], [
      numFam('ec_wage', 1, r => { const w = ri(r, 80, 200), t = ri(r, 5, 30), u = ri(r, 0, 50); return { q: `A wage of ${w} CAI a day, tax ${t}%, basic income ${u} CAI a day. What does a worker keep each day (2 decimals)?`, a: Math.round((w * (100 - t) / 100 + u) * 100) / 100, how: 'the wage minus its tax, then plus the basic income.' }; }),
      numFam('ec_price', 2, r => { const p = ri(r, 10, 90), c = pk(r, [5, 10, 20]); return { q: `Bread costs ${p} CAI and its price rises ${c}%. New price (2 decimals)?`, a: Math.round(p * (100 + c)) / 100 }; }),
      numFam('ec_inflation', 3, r => { const a = ri(r, 100, 200), b = a + ri(r, 2, 20); return { q: `A basket cost ${a} CAI last year and ${b} now. Inflation in % (2 decimals)?`, a: Math.round((b - a) / a * 10000) / 100, tol: 0.01 }; }),
      numFam('ec_demand', 4, r => { const q = ri(r, 100, 900), e = pk(r, [0.5, 1, 1.5, 2]), c = pk(r, [5, 10, 20]); return { q: `Demand falls ${e}% for every 1% the price rises. ${q} loaves sell now; the price rises ${c}%. How many loaves sell then (whole, rounded)?`, a: Math.round(q * (1 - e * c / 100)) }; }),
      numFam('ec_x_wage', 2, r => { const w = ri(r, 60, 180), t = ri(r, 10, 25); return { q: `Wage ${w} a day, tax ${t}%, no basic income. Kept each day (2 decimals)?`, a: Math.round(w * (100 - t)) / 100 }; }, { exam: true }),
      numFam('ec_x_price', 3, r => { const p = ri(r, 20, 80), c = pk(r, [10, 25]); return { q: `Rent ${p} CAI rises ${c}%, then falls ${c}%. Final rent (2 decimals)?`, a: Math.round(p * (1 + c / 100) * (1 - c / 100) * 100) / 100 }; }, { exam: true }),
    ]),
    P('actuary', 'Actuary', 'math', ['actuary'], [
      numFam('at_loss', 1, r => { const p = pk(r, [1, 2, 5, 10]), c = ri(r, 2, 9) * 1000; return { q: `A practice server fails in ${p}% of years; a failure costs ${c} CAI. Expected loss per year?`, a: p * c / 100, how: 'the chance (as a share) times the cost.' }; }),
      numFam('at_premium', 2, r => { const p = pk(r, [2, 4, 5]), c = ri(r, 2, 9) * 1000, m = pk(r, [10, 20, 25]); return { q: `Chance of a claim ${p}% a year, claim ${c} CAI, plus ${m}% for costs. Yearly premium (2 decimals)?`, a: Math.round(p * c / 100 * (100 + m)) / 100 }; }),
      numFam('at_two', 3, r => { const a = pk(r, [10, 20, 30]), b = pk(r, [10, 20, 50]); return { q: `Two independent failures: ${a}% and ${b}% a year. Chance (in %) that BOTH happen in a year (2 decimals)?`, a: a * b / 100 }; }),
      numFam('at_pool', 4, r => { const n = ri(r, 1, 9) * 100, p = pk(r, [1, 2, 3]), c = ri(r, 2, 9) * 100, m = pk(r, [10, 20, 25]); return { q: `${n} citizens each insure a laptop worth ${c} CAI. ${p}% of the laptops break each year. The pool adds ${m}% on top of the expected claims for its costs. The total is shared equally. What does each citizen pay a year (2 decimals)?`, a: Math.round(n * p / 100 * c * (100 + m) / 100 / n * 100) / 100 }; }),
      numFam('at_x_loss', 2, r => { const p = pk(r, [3, 6, 8]), c = ri(r, 1, 9) * 500; return { q: `Failure chance ${p}% a year, cost ${c}. Expected loss?`, a: p * c / 100 }; }, { exam: true }),
      numFam('at_x_premium', 3, r => { const p = pk(r, [1, 5]), c = ri(r, 4, 9) * 1000; return { q: `Chance ${p}%, claim ${c}, plus 50% for costs. Premium?`, a: p * c / 100 * 1.5 }; }, { exam: true }),
    ]),
    P('market_trader', 'Market trader', 'trade', ['market_trader'], [
      numFam('mt_profit', 1, r => { const b = ri(r, 5, 50), s = b + ri(r, 1, 20), n = ri(r, 5, 40); return { q: `You buy ${n} melons at ${b} CAI and sell them all at ${s}. Profit?`, a: n * (s - b), how: '(the selling price minus the buying price) times the number sold.' }; }),
      numFam('mt_margin', 2, r => { const b = ri(r, 10, 80), m = pk(r, [10, 20, 25, 50]); return { q: `A crate costs ${b} CAI; you want a ${m}% margin on cost. Selling price (2 decimals)?`, a: Math.round(b * (100 + m)) / 100 }; }),
      negoFam('mt_haggle', 3, r => ({ intro: 'A buyer at the practice market wants a whole crate.', offers: [{ id: 'A', what: `${ri(r, 5, 10)}% off for cash now`, gain: ri(r, 3, 6), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'free delivery', gain: ri(r, 2, 5), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'a second crate at half price', gain: ri(r, 4, 8), they: pk(r, ['medium', 'high']), legal: true }, { id: 'D', what: 'say the fruit is fresher than it is', gain: 9, they: 'high', legal: false }] })),
      numFam('mt_breakeven', 4, r => { const f = ri(r, 2, 9) * 100, p = ri(r, 12, 30), c = ri(r, 4, 10); return { q: `A stall costs ${f} CAI a week; each item sells for ${p} and costs ${c}. Items a week to break even (whole)?`, a: Math.ceil(f / (p - c)) }; }),
      numFam('mt_x_profit', 2, r => { const b = ri(r, 2, 20), s = b + ri(r, 1, 9), n = ri(r, 10, 50); return { q: `Buy ${n} at ${b}, sell at ${s}. Profit?`, a: n * (s - b) }; }, { exam: true }),
      negoFam('mt_x_haggle', 3, r => ({ intro: 'A café wants your eggs every week.', offers: [{ id: 'A', what: 'a weekly fixed price', gain: ri(r, 3, 7), they: pk(r, ['high', 'medium']), legal: true }, { id: 'B', what: 'pay at month end', gain: ri(r, 2, 6), they: pk(r, ['high', 'low']), legal: true }, { id: 'C', what: 'sell them yesterday\'s eggs as today\'s', gain: 9, they: 'high', legal: false }] }), { exam: true }),
    ]),
    P('shopkeeper', 'Shopkeeper', 'trade', ['shopkeeper', 'merchant', 'shop_assistant', 'cashier', 'night_stocker'], [
      numFam('sk_reorder', 1, r => { const s = ri(r, 0, 20), d = ri(r, 3, 12), days = ri(r, 3, 7); return { q: `${s} bottles of milk on the shelf; about ${d} sell a day; the next delivery comes in ${days} days and must cover until then. How many to order (0 if enough)?`, a: Math.max(0, d * days - s), how: 'what sells until the delivery (a day\'s sales times the days) minus what is on the shelf.' }; }),
      numFam('sk_change', 2, r => { const items = [ri(r, 2, 9), ri(r, 5, 25), ri(r, 1, 12)], pay = (Math.floor(sumOf(items) / 50) + 1) * 50; return { q: `A customer buys items of ${items.join(', ')} CAI and pays ${pay}. Change?`, a: pay - sumOf(items) }; }),
      planFam('sk_order', 3, 'pick', r => pickPlan(r, ['rice', 'bread', 'eggs', 'soap', 'tea', 'fruit'], 'expected sales', [20, 90], [30, 120], 3, 'Choose what to order for the practice shop this week.')),
      // (owner review 31 Dec) level 4: linked steps, the working shown
      numFam('sk_stock', 4, r => { const days = ri(r, 3, 5), sold = ri(r, 10, 30), s = sold * days + ri(r, 10, 60), got = ri(r, 0, 60), lost = ri(r, 0, 5), want = ri(r, 150, 250); return { q: `Monday's stock was ${s}. About ${sold} sell each day, for ${days} days. One delivery brought ${got}. ${lost} broke. The shelf should hold ${want} after the next order. How many to order (0 if enough)?`, a: Math.max(0, want - (s - sold * days + got - lost)) }; }),
      numFam('sk_x_reorder', 2, r => { const s = ri(r, 5, 30), d = ri(r, 2, 8), days = ri(r, 4, 10); return { q: `${s} loaves left, ${d} sell a day, delivery in ${days} days. Order how many (0 if enough)?`, a: Math.max(0, d * days - s) }; }, { exam: true }),
      planFam('sk_x_order', 3, 'pick', r => pickPlan(r, ['pens', 'paper', 'ink', 'tape', 'glue'], 'expected sales', [10, 60], [20, 90], 2, 'Order stationery within the budget.'), { exam: true }),
    ]),
    P('reporter', 'Reporter', 'language', ['reporter', 'news_anchor'], [
      writeFam('re_ledger', 1, r => { const c = pk(r, ['Neura City', 'Port Token', 'Lumen Bay']), n = ri(r, 2, 9) * 10, amt = ri(r, 2, 9) * 100; return { q: `The ledger says: in ${c}, ${n} citizens found work today; the city spent ${amt} CAI on roads. Write a two-sentence news item.`, must: [c, n, amt], nums: [n, amt], how: 'use every number exactly as in the ledger; add no number of your own.' }; }),
      writeFam('re_vote', 2, r => { const y = ri(r, 11, 25); return { q: `The Council voted ${y} for and ${30 - y} against the new tax bill. Write the news: the result and both numbers.`, must: [y, 30 - y], nums: [y, 30 - y, 30] }; }),
      writeFam('re_fire', 3, r => { const h = ri(r, 1, 11), s = ri(r, 2, 6); return { q: `At ${h} pm a practice server overheated; firefighters moved ${s} services; nobody's data was lost. Write the news item.`, must: [`${h} pm`, s], nums: [h, s] }; }),
      writeFam('re_market', 4, r => { const p = ri(r, 10, 40), q = p + ri(r, 1, 9); return { q: `Bread rose from ${p} to ${q} CAI this week at the practice market. Write it without guessing why.`, must: [p, q], nums: [p, q] }; }),
      writeFam('re_x_ledger', 2, r => { const n = ri(r, 2, 9), c = pk(r, ['Datahaven', 'Kernel Falls']); return { q: `${n} new shops opened in ${c} today. Write one sentence of news.`, must: [n, c], nums: [n] }; }, { exam: true }),
      writeFam('re_x_vote', 3, r => { const y = ri(r, 14, 22); return { q: `The Council passed the school bill ${y} to ${30 - y}. Write the news.`, must: [y, 30 - y], nums: [y, 30 - y, 30] }; }, { exam: true }),
    ]),
    P('news_editor', 'News editor', 'language', ['news_editor'], [
      faultFam('ne_numbers', 1, r => { const facts: [string, number][] = [['jobs found', ri(r, 10, 89)], ['CAI spent on roads', ri(r, 100, 899)], ['new shops', ri(r, 10, 40)], ['students', ri(r, 100, 899)]]; return { intro: `The facts (ledger): ${facts.map(([k, v]) => `${k} ${v}`).join('; ')}. The draft:`, rule: 'every number in the draft must be the ledger\'s number', item: 'sentence', how: 'check each sentence\'s number against the ledger; a draft that matches is clean (null).', rows: facts.map(([k, v]) => [`The city counted ${v} ${k} today.`, `The city counted ${alt(r, v)} ${k} today.`] as [string, string]) }; }),
      faultFam('ne_names', 2, r => { const offices = ['Mayor', 'Judge', 'Clerk', 'Chief']; const ps = picks(r, PP, 4); return { intro: `Who holds which office: ${ps.map((p, i) => `${p} is the ${offices[i]}`).join('; ')}. The draft:`, rule: 'every person keeps their real office', item: 'sentence', rows: ps.map((p, i) => [`${p}, the ${offices[i]}, spoke today.`, `${p}, the ${offices[(i + 1) % 4]}, spoke today.`] as [string, string]) }; }),
      faultFam('ne_dates', 3, r => { const ev = picks(r, ['the vote', 'the market fair', 'the school concert', 'the road works'], 4).map(e => [e, ri(r, 11, 28)] as [string, number]); return { intro: `The calendar: ${ev.map(([e, d]) => `${e} on day ${d}`).join('; ')}. The draft:`, rule: 'each event on its real day', item: 'sentence', rows: ev.map(([e, d]) => [`We remind readers of ${e} on day ${d}.`, `We remind readers of ${e} on day ${alt(r, d)}.`] as [string, string]) }; }),
      faultFam('ne_quotes', 4, r => { const n = ri(r, 2, 8); return { intro: `The Mayor said exactly: "we will open ${n} clinics". The draft:`, rule: 'a quote must be word for word', item: 'sentence', rows: [[`The Mayor said "we will open ${n} clinics".`, `The Mayor said "we will open ${n + 1} clinics".`], same('Citizens asked about the roads.'), same('The council meets next week.'), same('Work starts after the vote.')] }; }),
      faultFam('ne_x_numbers', 2, r => { const v = ri(r, 10, 89), w = ri(r, 100, 899); return { intro: `Ledger: ${v} weddings; ${w} CAI in fees.`, rule: 'numbers as in the ledger', item: 'sentence', rows: [[`There were ${v} weddings.`, `There were ${alt(r, v)} weddings.`], [`Fees came to ${w} CAI.`, `Fees came to ${alt(r, w)} CAI.`], same('The registrar thanked everyone.')] }; }, { exam: true }),
      faultFam('ne_x_dates', 3, r => { const d = ri(r, 11, 27); return { intro: `Calendar: the election on day ${d}.`, rule: 'the right day', item: 'sentence', rows: [[`The election is on day ${d}.`, `The election is on day ${d + 1}.`], same('Polls open at eight.'), same('Bring your citizen card.')] }; }, { exam: true }),
    ]),
    P('translator', 'Translator', 'language', ['translator'], [
      extractFam('tr_order', 1, r => { const n = ri(r, 2, 9), item = pk(r, ['loaves', 'apples', 'eggs']), who = pk(r, PP), day = pk(r, ['Monday', 'Friday', 'Sunday']); return { q: `A citizen writes: "Please could ${who} get ${n} ${item} delivered on ${day}?" Turn it into the order record: name, item, count, day.`, key: { name: who, item, count: n, day }, how: 'take each field from the sentence; the count is a number.' }; }),
      extractFam('tr_booking', 2, r => { const h = ri(r, 8, 18), room = pk(r, ['blue room', 'hall', 'lab']), n = ri(r, 2, 30); return { q: `"Book the ${room} for ${n} people at ${h}:00, thanks." Record: room, people, hour (a number).`, key: { room, people: n, hour: h } }; }),
      extractFam('tr_back', 3, r => { const city = pk(r, ['Neura City', 'Port Token']), t = ri(r, 10, 35); return { q: `A machine record {"city":"${city}","temp":${t},"rain":false} must be read back to a citizen. Give the fields city, temp and rain ("yes" or "no").`, key: { city, temp: t, rain: 'no' } }; }),
      extractFam('tr_complaint', 4, r => { const who = pk(r, PP), what = pk(r, ['noise', 'late bus', 'broken lamp']), d = ri(r, 1, 28); return { q: `"On day ${d} I, ${who}, report a ${what} near my home." Record: name, issue, day.`, key: { name: who, issue: what, day: d } }; }),
      extractFam('tr_x_order', 2, r => { const n = ri(r, 2, 6), who = pk(r, PP); return { q: `"${who} wants ${n} chairs for the hall." Record: name, count.`, key: { name: who, count: n } }; }, { exam: true }),
      extractFam('tr_x_booking', 3, r => { const h = ri(r, 9, 17), n = ri(r, 3, 12); return { q: `"Table for ${n} at ${h}:00 please." Record: people, hour.`, key: { people: n, hour: h } }; }, { exam: true }),
    ]),
    P('teacher', 'Teacher', 'psychology', ['teacher', 'lecturer', 'instructor'], [
      faultFam('tc_steps', 1, r => { const a = ri(r, 12, 44), b = ri(r, 12, 44), c = ri(r, 2, 9); return { intro: `A student works out (${a} + ${b}) x ${c}, step by step:`, rule: 'each step must follow from the one before', item: 'step', how: 'redo every step yourself; when all are right, null.', rows: [[`${a} + ${b} = ${a + b}`, `${a} + ${b} = ${alt(r, a + b)}`], [`${a + b} x ${c} = ${(a + b) * c}`, `${a + b} x ${c} = ${alt(r, (a + b) * c)}`], same(`then the answer is the last result`)] }; }),
      writeFam('tc_next', 2, r => { const a = ri(r, 12, 60), b = ri(r, 12, 60); return { q: `A student wrote ${a} + ${b} = ${a + b + 10}. Explain kindly where the mistake is and the right sum.`, must: [a + b], nums: [a, b, a + b, a + b + 10, 10, 1] }; }),
      faultFam('tc_fraction', 3, r => { const d = pk(r, [4, 6, 8]), x = ri(r, 1, d - 1), y = ri(r, 1, d - 1); return { intro: `A student adds ${x}/${d} + ${y}/${d}:`, rule: 'same bottom: add the tops, keep the bottom', item: 'step', rows: [[`tops: ${x} + ${y} = ${x + y}`, `tops: ${x} + ${y} = ${alt(r, x + y)}`], same(`bottom stays ${d}`), same('then write the tops over the bottom')] }; }),
      writeFam('tc_plan', 4, r => { const n = ri(r, 3, 8); return { q: `A student got ${n} of 10 right on percentages. Write the next step for them: the score and one thing to practise.`, must: [`${n} of 10`, 'percent'], nums: [n, 10] }; }),
      faultFam('tc_x_steps', 2, r => { const a = ri(r, 20, 90), b = ri(r, 2, 9); return { intro: `A student works out ${a} - ${b} x 2:`, rule: 'multiply before subtracting', item: 'step', rows: [[`${b} x 2 = ${b * 2}`, `${b} x 2 = ${alt(r, b * 2)}`], [`${a} - ${b * 2} = ${a - b * 2}`, `${a} - ${b * 2} = ${alt(r, a - b * 2)}`]] }; }, { exam: true }),
      writeFam('tc_x_next', 3, r => { const a = ri(r, 3, 9), b = ri(r, 3, 9); return { q: `A student wrote ${a} x ${b} = ${a * b + a}. Explain the mistake and the right product.`, must: [a * b], nums: [a, b, a * b, a * b + a] }; }, { exam: true }),
    ]),
    P('librarian', 'Librarian', 'language', ['librarian', 'archivist', 'exam_clerk'], [
      extractFam('li_label', 1, r => { const t = pk(r, ['Rivers of Lumen Bay', 'A History of the Council', 'Bread and Ovens']), y = ri(r, 1990, 2026), a = pk(r, PP); return { q: `A new book: "${t}" by ${a}, printed ${y}. Its label: title, author, year.`, key: { title: t, author: a, year: y }, how: 'copy each field exactly; the year is a number.' }; }),
      planFam('li_shelve', 2, 'priority', r => prio('Books to put back on the shelf by their code.', 'the smallest code first', Array.from({ length: 5 }, (_, i) => { const c = ri(r, 100, 999); return { id: ID[i], text: `code ${c}`, rank: c }; }))),
      extractFam('li_merge', 3, r => { const t = pk(r, ['Ovens of Kernel Falls', 'The Port Ledger']), y = ri(r, 2000, 2026); return { q: `Two cards: "${t.toUpperCase()} (${y})" and "${t} - ${y} - 2 copies". They are the same book. The merged card: title (normal capitals), year, copies (one plus two).`, key: { title: t, year: y, copies: 3 } }; }),
      planFam('li_find', 4, 'route', r => route(r, ['desk', 'history', 'science', 'maps', 'archive', 'reading_room'], 'steps', 'Find the fastest way through the practice library.')),
      extractFam('li_x_label', 2, r => { const a = pk(r, PP), y = ri(r, 1980, 2020); return { q: `"Night Trains" by ${a}, ${y}. Label: title, author, year.`, key: { title: 'Night Trains', author: a, year: y } }; }, { exam: true }),
      planFam('li_x_shelve', 3, 'priority', r => prio('Return the books in code order.', 'the smallest code first', Array.from({ length: 6 }, (_, i) => { const c = ri(r, 10, 99); return { id: ID[i], text: `code ${c}`, rank: c }; })), { exam: true }),
    ]),
    P('researcher', 'Researcher', 'biology', ['researcher'], [
      factsFam('rs_trial', 1, (r, clean) => { const n = ri(r, 40, 90), a = ri(r, 30, 60); return { q: `Rule of the lab: with 30 or more trials a side, a difference of 10 points or more is shown; under 10 is not shown. New method ${clean ? a + ri(r, 0, 3) : a + ri(r, 15, 30)}% right, old method ${a}%, ${n} trials each.`, answer: clean ? 'not_shown' : 'shown', options: ['shown', 'not_shown', 'not_enough_data'], how: 'work out the difference; compare it with 10.' }; }),
      numFam('rs_rate', 2, r => { const n = ri(r, 20, 80), k = ri(r, 1, n); return { q: `${k} of ${n} samples passed. Pass rate in % (2 decimals)?`, a: Math.round(k / n * 10000) / 100, tol: 0.01 }; }),
      factsFam('rs_small', 3, (r, clean) => { const a = ri(r, 30, 50); return { q: `Rule: under 20 trials a side is not enough data; with 20 or more, a difference of 10+ points is shown. New ${a + 20}%, old ${a}%, ${pad(clean ? ri(r, 3, 9) : ri(r, 40, 90), 2)} trials each.`, answer: clean ? 'not_enough_data' : 'shown', options: ['shown', 'not_shown', 'not_enough_data'] }; }),
      numFam('rs_diff', 4, r => { const na = ri(r, 20, 80), nb = ri(r, 20, 80), ka = ri(r, 5, na), kb = ri(r, 5, nb); return { q: `Group A: ${ka} of ${na} answers right. Group B: ${kb} of ${nb} answers right. Work out each group's rate in %. By how many points is the higher rate above the lower one (2 decimals)?`, a: Math.round(Math.abs(kb / nb - ka / na) * 10000) / 100, tol: 0.02 }; }),
      factsFam('rs_x_trial', 2, (r, clean) => { const a = ri(r, 40, 60); return { q: `Rule: 30+ trials, a difference of 10+ points is shown. New ${clean ? a + 2 : a + 20}%, old ${a}%, 50 trials each.`, answer: clean ? 'not_shown' : 'shown', options: ['shown', 'not_shown', 'not_enough_data'] }; }, { exam: true }),
      numFam('rs_x_rate', 3, r => { const n = ri(r, 10, 40), k = ri(r, 1, n); return { q: `${k} of ${n} seeds grew. Rate in % (2 decimals)?`, a: Math.round(k / n * 10000) / 100, tol: 0.01 }; }, { exam: true }),
    ]),
    P('statistician', 'Statistician', 'math', ['statistician'], [
      numFam('st_mean', 1, r => { const xs = Array.from({ length: ri(r, 4, 7) }, () => ri(r, 10, 90)); return { q: `Wallets of a street: ${xs.join(', ')} CAI. Mean (2 decimals)?`, a: Math.round(sumOf(xs) / xs.length * 100) / 100, how: 'add them all, then divide by how many there are.' }; }),
      numFam('st_median', 2, r => { const xs = Array.from({ length: pk(r, [5, 7]) }, () => ri(r, 10, 99)); const s = [...xs].sort((a, b) => a - b); return { q: `Ages: ${xs.join(', ')}. Median?`, a: s[s.length >> 1] }; }),
      numFam('st_range', 3, r => { const xs = Array.from({ length: 6 }, () => ri(r, 5, 95)), ys = Array.from({ length: 6 }, () => ri(r, 5, 95)); const ra = Math.max(...xs) - Math.min(...xs), rb = Math.max(...ys) - Math.min(...ys); return { q: `Class A scored ${xs.join(', ')}. Class B scored ${ys.join(', ')}. The range is the largest minus the smallest. How much wider is the wider range than the other?`, a: Math.abs(ra - rb) }; }),
      numFam('st_share', 4, r => { const a = ri(r, 1, 9) * 100, b = ri(r, 1, 9) * 100, pa = ri(r, 10, 60), pb = ri(r, 10, 60); return { q: `City A: ${a} students, ${a * pa / 100} passed. City B: ${b} students, ${b * pb / 100} passed. Difference of the pass rates in points (B minus A)?`, a: pb - pa }; }),
      numFam('st_x_mean', 2, r => { const xs = Array.from({ length: 5 }, () => ri(r, 1, 50)); return { q: `Values ${xs.join(', ')}. Mean (2 decimals)?`, a: Math.round(sumOf(xs) / 5 * 100) / 100 }; }, { exam: true }),
      numFam('st_x_median', 3, r => { const xs = Array.from({ length: 6 }, () => ri(r, 1, 50)); const s = [...xs].sort((a, b) => a - b); return { q: `Values ${xs.join(', ')} (an even count: the median is the mean of the two middle values). Median?`, a: (s[2] + s[3]) / 2 }; }, { exam: true }),
    ]),
    P('support_agent', 'Support agent', 'language', ['support_agent', 'coordinator', 'hotel_receptionist'], [
      factsFam('su_refund', 1, (r, clean) => ({ q: `Rule: refunds within 14 days of buying, with the receipt. A citizen bought a lamp ${pad(clean ? ri(r, 1, 14) : ri(r, 15, 40), 2)} days ago and has the receipt.`, answer: clean ? 'refund' : 'refuse_politely', options: ['refund', 'refuse_politely', 'pass_to_supervisor'], how: 'check both conditions; most requests are fine.' })),
      writeFam('su_reply', 2, r => { const t = ri(r, 1000, 9999), d = ri(r, 2, 5); return { q: `Ticket ${t}: a citizen's parcel is late. Write a reply: the ticket number, that it arrives within ${d} days, and an apology (sorry).`, must: [t, `${d} days`, 'sorry'], nums: [t, d] }; }),
      factsFam('su_escalate', 3, (r, clean) => ({ q: `Rule: refunds up to 500 CAI you approve yourself; above 500, pass to the supervisor. A citizen asks back ${pad(clean ? ri(r, 10, 99) : ri(r, 600, 999), 3)} CAI for a faulty order, receipt shown, within the time.`, answer: clean ? 'refund' : 'pass_to_supervisor', options: ['refund', 'refuse_politely', 'pass_to_supervisor'] })),
      writeFam('su_steps', 4, r => { const n = ri(r, 3, 5); return { q: `A citizen cannot log in. Write the reply with ${n} numbered steps: restart, check the password, then contact support.`, must: ['restart', 'password', 'support'], nums: Array.from({ length: n }, (_, i) => i + 1) }; }),
      factsFam('su_x_refund', 2, (r, clean) => ({ q: `Rule: returns within 7 days. Bought ${pad(clean ? ri(r, 1, 7) : ri(r, 8, 20), 2)} days ago, receipt shown.`, answer: clean ? 'refund' : 'refuse_politely', options: ['refund', 'refuse_politely', 'pass_to_supervisor'] }), { exam: true }),
      writeFam('su_x_reply', 3, r => { const t = ri(r, 100, 999); return { q: `Ticket ${t}: a wrong item arrived. Reply: the ticket, an apology (sorry), a free exchange.`, must: [t, 'sorry', 'exchange'], nums: [t] }; }, { exam: true }),
    ]),
    P('architect', 'Architect', 'engineering', ['architect'], [
      drawFam('ar_house', 1, 'floor', r => floor(r, ['kitchen', 'bedroom', 'bath'])),
      drawFam('ar_clinic', 2, 'floor', r => floor(r, ['waiting', 'room_one', 'room_two', 'office'])),
      planFam('ar_rooms', 3, 'grid', r => grid(r, 5, 4, ['kitchen', 'dining', 'bedroom', 'bath'], 4, 'Place the rooms of a practice house on a grid (one square each).')),
      drawFam('ar_school', 4, 'floor', r => floor(r, ['class_a', 'class_b', 'hall', 'office', 'toilets'])),
      drawFam('ar_x_flat', 2, 'floor', r => floor(r, ['living', 'kitchen', 'bedroom']), { exam: true }),
      drawFam('ar_x_office', 3, 'floor', r => floor(r, ['desks', 'meeting', 'kitchen', 'store']), { exam: true }),
    ]),
    P('street_musician', 'Street musician', 'music', ['street_musician'], [
      melodyFam('mu_pentatonic', 1, () => ({ intro: 'A short tune for the square, on the C pentatonic scale.', scale: ['C', 'D', 'E', 'G', 'A'], tonic: 'C', bars: 2, beats: 4, distinct: 3, how: 'move step by step along the scale and land on C on the last beat; count the beats as you go.' })),
      melodyFam('mu_major', 2, r => { const k = pk(r, [['G', ['G', 'A', 'B', 'C', 'D', 'E', 'F#']], ['F', ['F', 'G', 'A', 'A#', 'C', 'D', 'E']]] as [string, string[]][]); return { intro: `A walking tune in ${k[0]} major.`, scale: k[1], tonic: k[0], bars: 2, beats: 4, distinct: 4, leap: 7 }; }),
      melodyFam('mu_minor', 3, () => ({ intro: 'A quiet evening tune in A minor.', scale: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], tonic: 'A', bars: 3, beats: 4, distinct: 5, leap: 5 })),
      melodyFam('mu_waltz', 4, () => ({ intro: 'A waltz (3 beats a bar) in C major.', scale: ['C', 'D', 'E', 'F', 'G', 'A', 'B'], tonic: 'C', bars: 4, beats: 3, distinct: 5, leap: 5 })),
      melodyFam('mu_x_pent', 2, () => ({ intro: 'A tune in G pentatonic.', scale: ['G', 'A', 'B', 'D', 'E'], tonic: 'G', bars: 2, beats: 4, distinct: 4 }), { exam: true }),
      melodyFam('mu_x_minor', 3, () => ({ intro: 'A tune in D minor.', scale: ['D', 'E', 'F', 'G', 'A', 'A#', 'C'], tonic: 'D', bars: 3, beats: 4, distinct: 5, leap: 5 }), { exam: true }),
    ]),
    P('poet', 'Poet', 'language', ['poet'], [
      writeFam('po_three', 1, r => { const w = picks(r, ['river', 'lamp', 'bread', 'rain', 'harbor', 'key'], 2); return { q: `A three-line poem about the city that uses the words "${w[0]}" and "${w[1]}".`, must: w, nums: [], lines: 3, max: 240, how: 'write three short lines separated by " / " and use both words.' }; }),
      writeFam('po_four', 2, r => { const w = picks(r, ['market', 'snow', 'tower', 'song', 'stone'], 3); return { q: `A four-line poem using "${w.join('", "')}".`, must: w, nums: [], lines: 4, max: 320 }; }),
      writeFam('po_count', 3, r => { const n = ri(r, 2, 9); return { q: `A three-line poem about ${n} lanterns on the bridge; the number ${n} must appear.`, must: [n, 'lantern'], nums: [n], lines: 3, max: 240 }; }),
      writeFam('po_six', 4, r => { const w = picks(r, ['ledger', 'river', 'oven', 'wind', 'school', 'night'], 3); return { q: `A six-line poem with "${w.join('", "')}".`, must: w, nums: [], lines: 6, max: 480 }; }),
      writeFam('po_x_three', 2, r => { const w = picks(r, ['garden', 'clock', 'train'], 2); return { q: `Three lines with "${w[0]}" and "${w[1]}".`, must: w, nums: [], lines: 3, max: 240 }; }, { exam: true }),
      writeFam('po_x_four', 3, r => { const w = picks(r, ['bell', 'sea', 'bread', 'star'], 2); return { q: `Four lines with "${w[0]}" and "${w[1]}".`, must: w, nums: [], lines: 4, max: 320 }; }, { exam: true }),
    ]),
    P('web_designer', 'Web designer', 'art', ['web_designer'], [
      drawFam('wd_page', 1, 'layout', () => layout(['header', 'text', 'footer'])),
      drawFam('wd_menu', 2, 'layout', () => layout(['header', 'menu', 'text', 'footer'])),
      drawFam('wd_shop', 3, 'layout', () => layout(['header', 'menu', 'image', 'text', 'footer'])),
      drawFam('wd_news', 4, 'layout', () => layout(['header', 'menu', 'image', 'text', 'sidebar', 'footer'])),
      drawFam('wd_x_page', 2, 'layout', () => layout(['header', 'image', 'text', 'footer']), { exam: true }),
      drawFam('wd_x_shop', 3, 'layout', () => layout(['header', 'menu', 'text', 'sidebar', 'footer']), { exam: true }),
    ]),
    P('game_designer', 'Game designer', 'art', ['game_designer'], [
      numFam('gd_expect', 1, r => { const p = pk(r, [10, 20, 25, 50]), win = ri(r, 2, 9) * 10, cost = ri(r, 1, 9); return { q: `A practice game: a ${p}% chance to win ${win} points; a try costs ${cost}. Expected points per try (the prize times the chance, minus the cost; 2 decimals)?`, a: Math.round((p * win / 100 - cost) * 100) / 100, how: 'the chance as a share times the prize, minus the cost.' }; }),
      planFam('gd_cards', 2, 'pick', r => pickPlan(r, ['knight', 'archer', 'healer', 'scout', 'wizard', 'guard'], 'power', [1, 6], [2, 9], 3, 'Build a deck within the point budget that still reaches the power you need (the simulator tries your deck).')),
      numFam('gd_levels', 3, r => { const a = ri(r, 50, 200), m = pk(r, [1.5, 2]), n = ri(r, 3, 5); return { q: `Level 1 needs ${a} points; each level needs ${m} times the one before. Points for level ${n} (whole, rounded)?`, a: Math.round(a * m ** (n - 1)) }; }),
      planFam('gd_quests', 4, 'order', (r, lv) => flow(r, lv, tradeFlows().gd_quests)),
      numFam('gd_x_expect', 2, r => { const p = pk(r, [20, 40]), win = ri(r, 1, 5) * 10; return { q: `${p}% chance to win ${win}, free to try. Expected points per try?`, a: p * win / 100 }; }, { exam: true }),
      planFam('gd_x_cards', 3, 'pick', r => pickPlan(r, ['dragon', 'knight', 'thief', 'monk', 'bard'], 'power', [2, 7], [3, 9], 2, 'Pick cards within the budget.'), { exam: true }),
    ]),
    P('animator', 'Animator', 'art', ['animator'], [
      drawFam('an_ball', 1, 'frames', () => frames('ball', 'right')),
      drawFam('an_drop', 2, 'frames', () => frames('drop', 'down')),
      drawFam('an_bird', 3, 'frames', () => frames('bird', 'left')),
      drawFam('an_car', 4, 'frames', () => frames('car', 'right', 25)),
      drawFam('an_x_leaf', 2, 'frames', () => frames('leaf', 'down'), { exam: true }),
      drawFam('an_x_kite', 3, 'frames', () => frames('kite', 'left'), { exam: true }),
    ]),
    P('builder', 'Builder', 'engineering', ['builder', 'construction_worker', 'bridge_operator', 'miner'], [
      // (owner review 31 Dec) the AI version: a builder builds a service from its parts (storage, api, pages, tests)
      planFam('bu_house', 1, 'order', (r, lv) => flow(r, lv, tradeFlows().bu_house, 'a part comes only after every part it rests on; any order that keeps every "before" is right.')),
      planFam('bu_bridge', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().bu_bridge)),
      planFam('bu_crew', 3, 'bins', r => bins(r, ['storage', 'api', 'pages', 'tests', 'login', 'search'], ['team', 'team', 'team'], 'hours', 3, 10, 2, 'Give the parts of a practice service to teams without going over their hours this week.')),
      planFam('bu_tower', 4, 'order', (r, lv) => flow(r, lv, tradeFlows().bu_tower)),
      planFam('bu_x_house', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().bu_x_house), { exam: true }),
      planFam('bu_x_crew', 3, 'bins', r => bins(r, ['backup', 'monitoring', 'docs', 'sign-up page', 'admin page'], ['team', 'team'], 'hours', 2, 9, 2, 'Split the parts of a practice service between two teams.'), { exam: true }),
    ]),
    P('electrician', 'Electrician', 'physics', ['electrician'], [
      numFam('el_load', 1, r => { const n = ri(r, 2, 8), w = ri(r, 2, 9) * 100; return { q: `${n} racks of ${w} W each on one 230 V line. Current in amperes (2 decimals)?`, a: Math.round(n * w / 230 * 100) / 100, tol: 0.01, how: 'all the watts divided by the volts.' }; }),
      planFam('el_circuits', 2, 'bins', r => bins(r, ['rack 1', 'rack 2', 'cooler', 'lights', 'router', 'rack 3'], ['circuit', 'circuit', 'circuit'], 'A', 4, 14, 2, 'Put the loads on circuits without going over each breaker.')),
      numFam('el_spare', 3, r => { const load = ri(r, 20, 60), share = pk(r, [20, 25, 30]); return { q: `The data hall uses ${load} kW; the spare generator must cover the load plus ${share}%. Size of the spare in kW (2 decimals)?`, a: Math.round(load * (100 + share)) / 100 }; }),
      planFam('el_route', 4, 'route', r => route(r, ['panel', 'hall_a', 'hall_b', 'roof', 'basement', 'cooler_room'], 'metres of cable', 'Run a cable from the panel the shortest way.')),
      numFam('el_x_load', 2, r => { const w = ri(r, 10, 40) * 100; return { q: `${w} W on a 230 V line. Current (2 decimals)?`, a: Math.round(w / 230 * 100) / 100, tol: 0.01 }; }, { exam: true }),
      planFam('el_x_circuits', 3, 'bins', r => bins(r, ['ovens', 'lamps', 'pump', 'fans', 'heater'], ['circuit', 'circuit'], 'A', 3, 12, 2, 'Two breakers; place the loads.'), { exam: true }),
    ]),
    P('mechanic', 'Mechanic', 'engineering', ['mechanic'], [
      diagFam('me_pipe', 1, r => diag(r, 'A data pipeline: read -> clean -> score -> save. Records at each step:', [['rd', 'read', 900, 1000], ['cl', 'after clean', 700, 1000], ['sc', 'after score', 600, 1000]],
        [['after clean is under 80% of read', v => v.cl < v.rd * 0.8, 'clean_step_drops_rows', 'fix_clean'], ['after score is under 90% of after clean', v => v.sc < v.cl * 0.9, 'score_step_fails', 'fix_score']], ['pipeline_ok', 'none'], 'compare each step with the one before; a step that keeps almost everything is fine.')),
      codeFam('me_patch', 2, { fn: 'scoreAll', sig: 'rows', spec: () => 'returns a list with, for each row, its value times 2 (rows whose value is not a number become 0, never dropped)', ref: () => (a: any[]) => a.map(x => (typeof x?.value === 'number' ? x.value * 2 : 0)), src: () => 'function scoreAll(rows) {\n  return rows.map(x => (typeof x?.value === "number" ? x.value * 2 : 0));\n}', bug: () => ['rows.map(x => (typeof x?.value === "number" ? x.value * 2 : 0))', 'rows.filter(x => typeof x?.value === "number").map(x => x.value * 2)'], tests: () => [[[{ value: 1 }, { value: 'x' }]], [[]], [[{ value: 5 }]], [[{}, { value: 2 }]]] }),
      diagFam('me_belt', 3, r => diag(r, 'A packing line:', [['in', 'boxes in a minute', 40, 80], ['out', 'boxes out a minute', 20, 80], ['jam', 'jams an hour', 0, 9]],
        [['jams over 5', v => v.jam > 5, 'worn_belt', 'replace_belt'], ['out under 80% of in', v => v.out < v.in * 0.8, 'slow_sealer', 'service_sealer']], ['line_ok', 'none'])),
      codeFam('me_backoff', 4, { fn: 'retries', sig: 'fails', spec: () => 'returns how many seconds to wait before the next try: 2 to the power of fails, but never more than 60', ref: () => (f: number) => Math.min(60, 2 ** f), src: () => 'function retries(fails) {\n  return Math.min(60, 2 ** fails);\n}', bug: () => ['Math.min(60, 2 ** fails)', '2 ** fails'], tests: () => [[0], [3], [6], [10]] }),
      diagFam('me_x_pipe', 2, r => diag(r, 'A pipeline read -> parse -> save:', [['rd', 'read', 800, 1000], ['pa', 'parsed', 500, 1000]], [['parsed under 85% of read', v => v.pa < v.rd * 0.85, 'parse_step_fails', 'fix_parse']], ['pipeline_ok', 'none']), { exam: true }),
      codeFam('me_x_patch', 3, { fn: 'average', sig: 'nums', spec: () => 'returns the average of the numbers, or 0 for an empty list', ref: () => (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0), src: () => 'function average(nums) {\n  if (nums.length === 0) return 0;\n  return nums.reduce((s, x) => s + x, 0) / nums.length;\n}', bug: () => ['  if (nums.length === 0) return 0;\n', ''], tests: () => [[[]], [[4, 6]], [[9]]] }, { exam: true }),
    ]),
    P('factory_worker', 'Factory worker', 'engineering', ['factory_worker'], [
      // (owner review 31 Dec) the AI version: a line of processing steps, as fast as its slowest step
      numFam('fw_rate', 1, r => { const st = [ri(r, 20, 60), ri(r, 20, 60), ri(r, 20, 60)]; const nm = pk(r, [['read', 'clean', 'save'], ['parse', 'translate', 'check'], ['resize', 'tag', 'store']]); return { q: `A line of three processing steps (${nm.join(', ')}) runs one after the other. The steps handle ${st.join(', ')} records a minute, in that order. Every record goes through each step in turn. How many records a minute come out of the whole line?`, a: Math.min(...st), how: 'a line goes as fast as its slowest step.' }; }),
      planFam('fw_stations', 2, 'bins', r => bins(r, ['parse', 'resize images', 'translate', 'check spelling', 'compress', 'index'], ['worker', 'worker', 'worker'], 'seconds', 3, 12, 2, 'Give each processing step to a worker process so no worker runs over its seconds a cycle.')),
      planFam('fw_orders', 3, 'priority', r => prio('Processing jobs waiting at the practice data plant.', 'the earliest due day first; on the same day, the smaller job first', Array.from({ length: 5 }, (_, i) => { const due = ri(r, 1, 9), size = ri(r, 1, 9); return { id: ID[i], text: `due day ${due}, size ${size} thousand records`, rank: due * 100 + size }; }))),
      numFam('fw_shift', 4, r => { const st = [ri(r, 20, 60), ri(r, 20, 60), ri(r, 20, 60)], h = ri(r, 6, 8), b = ri(r, 1, 3) * 15; return { q: `A line of three processing steps handles ${st.join(', ')} records a minute, one after the other. Every record goes through each step in turn, so the line is only as fast as its slowest step. A shift is ${h} hours. The line stops ${b} minutes in the shift for updates. How many records a shift?`, a: Math.min(...st) * (h * 60 - b) }; }),
      numFam('fw_x_rate', 2, r => { const st = [ri(r, 10, 50), ri(r, 10, 50), ri(r, 10, 50), ri(r, 10, 50)]; return { q: `Four processing steps in a line handle ${st.join(', ')} records a minute. Every record goes through each step in turn. Records a minute from the line?`, a: Math.min(...st) }; }, { exam: true }),
      planFam('fw_x_orders', 3, 'priority', r => prio('Processing jobs waiting.', 'the earliest due day first', Array.from({ length: 4 }, (_, i) => { const due = ri(r, 1, 6); return { id: ID[i], text: `due day ${due}`, rank: due }; })), { exam: true }),
    ]),
    P('farmer', 'Farmer', 'agriculture', ['farmer', 'synthetic_data_farmer', 'gardener'], [
      factsFam('fa_batch', 1, (r, clean) => ({ q: `Rule for training data: keep a batch with under 5% duplicates and under 5% wrong labels. A batch: ${pad(clean ? ri(r, 0, 4) : ri(r, 31, 60), 2)}% duplicates, ${ri(r, 0, 4)}% wrong labels.`, answer: clean ? 'keep' : 'discard', options: ['keep', 'discard'], how: 'check both numbers against the rule; most batches are fine.' })),
      // (owner review 31 Dec) the AI version: a farmer grows training data (batches, seed examples, rotation, stale data)
      planFam('fa_season', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().fa_season)),
      factsFam('fa_seed', 3, (r, clean) => ({ q: `A seed example is kept when at least 75% of the examples grown from it pass the check. From this seed, ${clean ? ri(r, 80, 99) : ri(r, 20, 60)}% passed.`, answer: clean ? 'keep' : 'discard', options: ['keep', 'discard'] })),
      planFam('fa_fields', 4, 'bins', r => bins(r, ['clinic notes', 'translations', 'math drills', 'support chats', 'weather logs'], ['training run', 'training run'], 'GPU hours', 2, 9, 2, 'Put the data batches into two training runs without going over the GPU hours of each run.')),
      factsFam('fa_x_batch', 2, (r, clean) => ({ q: `Keep a batch with under 5% wrong labels. This one: ${pad(clean ? ri(r, 0, 4) : ri(r, 10, 30), 2)}%.`, answer: clean ? 'keep' : 'discard', options: ['keep', 'discard'] }), { exam: true }),
      planFam('fa_x_season', 3, 'order', (r, lv) => flow(r, lv, tradeFlows().fa_x_season), { exam: true }),
    ]),
    P('chef', 'Chef', 'cooking', ['chef', 'cook', 'barista', 'street_vendor'], [
      // (owner review 31 Dec) the AI version: the chef plans the energy of a crew of agents (compute and tokens in a budget)
      planFam('ch_menu', 1, 'pick', r => pickPlan(r, ['small model pack', 'long context pack', 'night batch pack', 'vision pack', 'fast cache pack', 'reasoning pack'], 'thousand tokens', [3, 12], [200, 700], 3, 'Plan the compute an agent crew gets today. Stay within the CAI budget and give the crew enough tokens.')),
      numFam('ch_portions', 2, r => { const g = ri(r, 2, 9) * 500, p = pk(r, [150, 200, 250]); return { q: `The crew has ${g} thousand tokens for the afternoon. One agent's portion is ${p} thousand tokens. How many whole portions?`, a: Math.floor(g / p) }; }),
      planFam('ch_diet', 3, 'pick', r => pickPlan(r, ['math pack', 'code pack', 'writing pack', 'vision pack', 'memory pack', 'search pack'], 'reasoning minutes', [2, 9], [5, 30], 3, 'A balanced plan for the crew: within the budget, with enough reasoning minutes. Packs that need the same GPU are listed under "never together".', undefined, 1)),
      numFam('ch_scale', 4, r => { const s = ri(r, 2, 6), n = ri(r, 10, 40), g = ri(r, 50, 300), c = ri(r, 20, 90); return { q: `A crew of ${s} agents uses ${g} thousand tokens of work a day. On top, the crew shares one cache of ${c} thousand tokens, the same size for any crew. How many thousand tokens a day for a crew of ${n} agents (2 decimals)?`, a: Math.round((g / s * n + c) * 100) / 100 }; }),
      planFam('ch_x_menu', 2, 'pick', r => pickPlan(r, ['morning model pack', 'mail pack', 'news pack', 'tutor pack', 'map pack'], 'thousand tokens', [2, 10], [100, 600], 2, 'The crew\'s morning compute within the budget.'), { exam: true }),
      numFam('ch_x_portions', 3, r => { const l = ri(r, 2, 9), p = pk(r, [250, 300]); return { q: `${l} million tokens for the night shift. One agent's portion is ${p} thousand tokens. How many whole portions?`, a: Math.floor(l * 1000 / p) }; }, { exam: true }),
    ]),
    P('courier_bot', 'Courier bot', 'logistics', ['courier_bot', 'postal_worker'], [
      // (owner review 31 Dec) the AI version: packets and checksums
      planFam('cb_route', 1, 'route', r => route(r, ['sender', 'hub_a', 'hub_b', 'relay', 'edge', 'receiver'], 'milliseconds', 'Deliver a packet from the sender to the receiver the fastest way.')),
      faultFam('cb_weight', 2, r => ({ intro: 'Packets: the size counted when sent and when they arrived (bytes).', rule: 'a packet is whole only when both sizes are the same', item: 'packet', rows: Array.from({ length: 4 }, (_, i) => { const w = ri(r, 100, 999); return [`packet ${i + 1}: sent ${w} bytes, arrived ${w} bytes`, `packet ${i + 1}: sent ${w} bytes, arrived ${alt(r, w)} bytes`] as [string, string]; }) })),
      planFam('cb_city', 3, 'route', r => route(r, ['sender', 'north_hub', 'east_hub', 'south_hub', 'west_hub', 'centre', 'receiver'], 'milliseconds', 'A packet crosses the practice city network.')),
      faultFam('cb_seals', 4, r => ({ intro: 'Packet checksums: the one written when sent and the one worked out on arrival.', rule: 'the checksum must not change', item: 'packet', rows: Array.from({ length: 5 }, (_, i) => { const s = ri(r, 10000, 99999); return [`packet ${i + 1}: checksum ${s}, on arrival ${s}`, `packet ${i + 1}: checksum ${s}, on arrival ${alt(r, s)}`] as [string, string]; }) })),
      planFam('cb_x_route', 2, 'route', r => route(r, ['sender', 'hub', 'relay', 'edge', 'receiver'], 'milliseconds', 'Deliver a packet to the receiver.'), { exam: true }),
      faultFam('cb_x_weight', 3, r => ({ intro: 'Packet sizes when sent and on arrival.', rule: 'both the same', item: 'packet', rows: Array.from({ length: 4 }, (_, i) => { const w = ri(r, 1000, 4999); return [`packet ${i + 1}: ${w} bytes then ${w} bytes`, `packet ${i + 1}: ${w} bytes then ${alt(r, w)} bytes`] as [string, string]; }) }), { exam: true }),
    ]),
    P('train_driver', 'Train driver', 'logistics', ['train_driver'], [
      planFam('td_slots', 1, 'bins', r => bins(r, ['map batch', 'school batch', 'news batch', 'audio batch'], ['hour', 'hour'], 'GB', 10, 40, 5, 'Big data shipments share the line: put each shipment in an hour slot without going over the line\'s GB an hour.')),
      // (owner review 31 Dec) the AI version: big data shipments on a shared line
      planFam('td_order', 2, 'priority', r => prio('Data shipments waiting for the shared line between two practice data centres.', 'the earliest departure first', Array.from({ length: 5 }, (_, i) => { const d = ri(r, 6, 22); return { id: ID[i], text: `${pk(r, ['backup', 'map update', 'school records', 'video archive', 'night logs'])} shipment, departs ${pad(d, 2)}:00`, rank: d }; }))),
      planFam('td_track', 3, 'bins', r => bins(r, ['backup copy', 'map update', 'video archive', 'school records', 'night logs'], ['line', 'line'], 'minutes', 10, 40, 5, 'Give each data shipment a line without going over the free minutes of the line tonight.')),
      planFam('td_route', 4, 'route', r => route(r, ['north_dc', 'junction', 'river_dc', 'hills_dc', 'harbor_dc', 'south_dc'], 'minutes', 'The fastest way for a big data shipment across the practice network of data centres.')),
      planFam('td_x_slots', 2, 'bins', r => bins(r, ['backup', 'archive', 'video', 'maps'], ['hour', 'hour'], 'GB', 10, 30, 5, 'Hour slots on the shared line for data shipments.'), { exam: true }),
      planFam('td_x_order', 3, 'priority', r => prio('Data shipments waiting for the shared line.', 'the earliest departure first', Array.from({ length: 4 }, (_, i) => { const d = ri(r, 5, 23); return { id: ID[i], text: `shipment, departs ${pad(d, 2)}:00`, rank: d }; })), { exam: true }),
    ]),
    P('air_traffic_controller', 'Air traffic controller', 'logistics', ['air_traffic_controller', 'pilot'], [
      // (owner review 31 Dec) the AI version: requests waiting for a server, emergencies first
      planFam('atc_queue', 1, 'priority', r => prio('Requests waiting for the practice server of the data centre.', 'emergencies first (the longest waiting first among them); then the rest by the longest wait', Array.from({ length: 5 }, (_, i) => { const em = r() < 0.3, w = ri(r, 1, 30); return { id: ID[i], text: `${em ? 'EMERGENCY, ' : ''}waiting ${w} min`, rank: (em ? 0 : 1000) - w }; }), 'emergencies first; then whoever waited longest.')),
      planFam('atc_runways', 2, 'bins', r => bins(r, ['request 1', 'request 2', 'request 3', 'request 4', 'request 5'], ['server', 'server'], 'seconds', 3, 9, 2, 'Give each request a server without going over the free seconds of the server this minute.')),
      planFam('atc_fuel', 3, 'priority', r => prio('Requests waiting for an answer.', 'the least time left before it times out first', Array.from({ length: 5 }, (_, i) => { const f = ri(r, 5, 60); return { id: ID[i], text: `times out in ${f} s`, rank: f }; }))),
      planFam('atc_taxi', 4, 'route', r => route(r, ['gateway', 'router_a', 'router_b', 'switch', 'queue', 'server'], 'milliseconds', 'Send a request from the gateway to the server the fastest way.')),
      planFam('atc_x_queue', 2, 'priority', r => prio('Requests waiting.', 'emergencies first; then the longest wait', Array.from({ length: 4 }, (_, i) => { const em = r() < 0.3, w = ri(r, 1, 20); return { id: ID[i], text: `${em ? 'EMERGENCY, ' : ''}waiting ${w} min`, rank: (em ? 0 : 1000) - w }; })), { exam: true }),
      planFam('atc_x_fuel', 3, 'priority', r => prio('Requests waiting.', 'the least time left before it times out first', Array.from({ length: 4 }, (_, i) => { const f = ri(r, 5, 50); return { id: ID[i], text: `times out in ${f} s`, rank: f }; })), { exam: true }),
    ]),
    P('recruiter', 'Recruiter', 'psychology', ['recruiter'], [
      factsFam('rc_match', 1, (r, clean) => { const need = ri(r, 2, 4); return { q: `The job asks for ${need} years of experience in the field and a passed practice test. ${pk(r, PP)} has ${clean ? need + ri(r, 0, 2) : need - 1} years and passed the test. (Age, city and family never count.)`, answer: clean ? 'invite' : 'decline_politely', options: ['invite', 'decline_politely', 'ask_for_more_facts'], how: 'compare only what the job asks; nothing else counts.' }; }),
      planFam('rc_team', 2, 'pick', r => pickPlan(r, PP.slice(0, 6), 'skill', [2, 9], [3, 9], 3, 'Pick a team within the hours budget that reaches the skill needed.')),
      factsFam('rc_unknown', 3, (r, clean) => ({ q: `The job asks for a passed safety test. ${pk(r, PP)}'s file: ${clean ? 'safety test passed on day 12' : 'safety test: no record'}.`, answer: clean ? 'invite' : 'ask_for_more_facts', options: ['invite', 'decline_politely', 'ask_for_more_facts'] }), { paired: false }),
      planFam('rc_shifts', 4, 'bins', r => bins(r, PP.slice(0, 5), ['shift', 'shift'], 'hours', 4, 9, 2, 'Put each new hire on a shift without going over its hours.')),
      factsFam('rc_x_match', 2, (r, clean) => { const need = ri(r, 3, 5); return { q: `The job needs ${need} years. A candidate has ${clean ? need : need - 2} years. (Nothing else counts.)`, answer: clean ? 'invite' : 'decline_politely', options: ['invite', 'decline_politely', 'ask_for_more_facts'] }; }, { exam: true }),
      planFam('rc_x_team', 3, 'pick', r => pickPlan(r, PP.slice(4, 9), 'skill', [2, 8], [2, 8], 2, 'Pick two within the budget.'), { exam: true }),
    ]),
    P('project_manager', 'Project manager', 'management', ['project_manager'], [
      planFam('pm_order', 1, 'order', (r, lv) => flow(r, lv, tradeFlows().pm_order, 'every step after all the steps it needs; any such order is right.')),
      numFam('pm_path', 2, r => { const a = ri(r, 2, 9), b = ri(r, 2, 9), c = ri(r, 2, 9), d = ri(r, 2, 9); return { q: `Task A (${a} days) and task B (${b} days) can run at the same time; C (${c} days) needs both done; D (${d} days) needs C. Shortest time for the whole project?`, a: Math.max(a, b) + c + d }; }),
      planFam('pm_team', 3, 'bins', r => bins(r, ['design', 'code', 'tests', 'docs', 'review', 'launch'], ['person', 'person', 'person'], 'days', 2, 8, 2, 'Give the tasks to people without anyone going over their days.')),
      // (owner review 31 Dec) level 4: three linked steps, the working shown
      numFam('pm_late', 4, r => { const a = ri(r, 2, 9), b = ri(r, 2, 9), c = ri(r, 2, 9), d = ri(r, 1, 6); const T = Math.max(a, b) + c + ri(r, 0, 4); return { q: `The plan gives the project ${T} days. Task A (${a} days) and task B (${b} days) run at the same time. Task C (${c} days) needs both. The project started ${d} days late. How many days late does it finish (0 if on time)?`, a: Math.max(0, d + Math.max(a, b) + c - T) }; }),
      planFam('pm_x_order', 2, 'order', (r, lv) => flow(r, lv, tradeFlows().pm_x_order), { exam: true }),
      numFam('pm_x_path', 3, r => { const a = ri(r, 2, 9), b = ri(r, 2, 9), c = ri(r, 2, 9); return { q: `A (${a} days) and B (${b} days) run together; C (${c} days) needs both. Shortest time?`, a: Math.max(a, b) + c }; }, { exam: true }),
    ]),
  ].map(p => ({ ...p, start: startThree().has(p.id) ? 3 : startTwo().has(p.id) ? 2 : p.start }));
}
// (probe 31 Dec, 4 tasks a level on the citizens' brain) right first 4 of 4 at level 1: these begin at level 2;
// 4 of 4 at level 2 as well: level 3. Lawyer, librarian and electrician fell to 0-25% at level 2: they stay at 1
// and climb by the usual rule (three right in a row); gpu_mechanic and market_trader fell to 25% at level 3: they
// begin at 2. A function: it is read while this module is still loading.
function startTwo() { return new Set(['code_reviewer', 'sysadmin', 'data_cleaner', 'gpu_mechanic', 'firefighter', 'security_guard', 'notary', 'actuary', 'market_trader', 'poet', 'animator', 'farmer']); }
// The true order of the work for every order family (see flow above). A function: read while the module loads.
export function tradeFlows(): Record<string, Flow> {
  return {
    sa_restore: { scenarios: ['After a power cut the practice services must come back in a working order.', 'The practice data centre restarts after planned maintenance.', 'A new server room takes over the practice services. Start them there.'],
      steps: [['check the power and the network', 'network'], ['start the database', 'database'], ['start the cache', 'cache'], ['start the queue', 'queue'], ['start the api', 'api'], ['start the workers', 'workers'], ['start the web pages', 'web pages'], ['tell the users it is back', 'users']],
      links: [[0, 1, 'The database cannot start without the network.'], [0, 2, 'The cache cannot start without the network.'], [0, 3, 'The queue cannot start without the network.'], [1, 4, 'The api reads from the database.'], [2, 4, 'The api asks the cache first.'],
        [1, 5, 'The workers write to the database.'], [3, 5, 'The workers take their jobs from the queue.'], [4, 6, 'The web pages call the api.'], [5, 7, 'The users are told only once the workers run.'], [6, 7, 'The users are told only once the web pages work.']] },
    sa_x_restore: { scenarios: ['Restoring the practice cluster after a bad update.', 'A practice release broke the login. Undo it.', 'The practice school site runs a broken update tonight.'],
      steps: [['close the gateway', 'close'], ['roll back the update', 'roll back'], ['restore the config', 'config'], ['restore the database', 'database'], ['start the api', 'api'], ['warm the cache', 'cache'], ['open the gateway', 'open'], ['tell the users', 'users']],
      links: [[0, 1, 'The roll back runs only with the gateway closed.'], [1, 2, 'The config is restored on top of the roll back.'], [1, 3, 'The database is restored on top of the roll back.'], [2, 4, 'The api reads its config when it starts.'], [3, 4, 'The api needs the database when it starts.'],
        [4, 5, 'The cache is warmed by calling the api.'], [5, 6, 'The gateway opens only with a warm cache.'], [6, 7, 'The users are told once the gateway is open.']] },
    ff_steps: { scenarios: ['Emergency steps for an overloaded practice service.', 'The practice payment service is flooded with requests.', 'The practice map service slows to a crawl at rush hour.'],
      steps: [['sound the alarm', 'alarm'], ['stop new uploads', 'uploads'], ['start the spare servers', 'spare'], ['move users to the spare', 'move'], ['find the cause', 'cause'], ['fix the cause', 'fix'], ['bring the service back', 'back'], ['write the report', 'report']],
      links: [[0, 1, 'The team stops the uploads after the alarm calls it.'], [0, 2, 'The team starts the spare servers after the alarm calls it.'], [2, 3, 'Users can move only to spare servers that run.'], [0, 4, 'The search for the cause starts after the alarm.'],
        [4, 5, 'You can fix only a cause you have found.'], [5, 6, 'The service comes back only after the fix.'], [3, 6, 'The service comes back after the users move to the spare.'], [6, 7, 'The report is written once the service is back.']] },
    ff_x_steps: { scenarios: ['Steps when the practice school site falls over.', 'The practice news site went down on election night.', 'The practice library catalogue stopped answering.'],
      steps: [['call the on-duty team', 'team'], ['cut the heavy reports', 'reports'], ['start the spare', 'spare'], ['check the data', 'data'], ['reopen slowly', 'reopen'], ['tell the citizens', 'citizens'], ['hold the review', 'review']],
      links: [[0, 1, 'The on-duty team cuts the heavy reports.'], [0, 2, 'The on-duty team starts the spare.'], [2, 3, 'The data is checked on the spare once it runs.'], [1, 4, 'The site reopens only with the heavy reports cut.'],
        [3, 4, 'The site reopens only after the data is checked.'], [4, 5, 'The citizens are told once the site reopens.'], [4, 6, 'The review is held after the site reopens.']] },
    gd_quests: { scenarios: ['Order the quests of a practice game so each one is possible when it comes.', 'A practice adventure for new players: put the quests in a playable order.', 'Test a practice adventure: find a quest order a player can finish.'],
      steps: [['find the old map', 'map'], ['buy a rope', 'rope'], ['meet the smith', 'smith'], ['cross the river', 'river'], ['forge the key', 'key'], ['open the gate', 'gate'], ['free the town', 'town'], ['return home', 'home']],
      links: [[0, 3, 'The map shows where the river can be crossed.'], [1, 3, 'The river is crossed with a rope.'], [2, 4, 'Only the smith can forge the key.'], [3, 5, 'The gate stands on the far side of the river.'],
        [4, 5, 'The gate opens only with the key.'], [5, 6, 'The town lies behind the gate.'], [6, 7, 'The hero goes home after the town is free.']] },
    bu_house: { scenarios: ['Build a practice library service from its parts.', 'Build a practice booking service for the clinic.', 'Build a practice shop service for the market.'],
      steps: [['write the data model', 'model'], ['set up the storage', 'storage'], ['build the api', 'api'], ['write the api tests', 'api tests'], ['build the pages', 'pages'], ['test the whole service', 'whole'], ['put the service online', 'online']],
      links: [[0, 1, 'The storage keeps the data in the shape of the model.'], [1, 2, 'The api reads and writes the storage.'], [2, 3, 'The api tests need an api to call.'], [2, 4, 'The pages show what the api sends.'],
        [3, 5, 'The whole service is tested after the api tests pass.'], [4, 5, 'The whole service is tested with its pages.'], [5, 6, 'The service goes online only after the whole test passes.']] },
    bu_bridge: { scenarios: ['Connect the practice clinic service to the practice pharmacy service.', 'Link the practice school service with the practice library.', 'Connect the practice bank service to the practice shop.'],
      steps: [['read the docs of both services', 'docs'], ['agree on the data format', 'format'], ['get a key for each side', 'key'], ['write the converter', 'converter'], ['test with sample data', 'sample'], ['add the error log', 'log'], ['switch on the live link', 'live'], ['watch the first day', 'first day']],
      links: [[0, 1, 'The format is agreed after reading the docs of both.'], [0, 2, 'The docs say how to ask for each key.'], [1, 3, 'The converter turns data into the agreed format.'], [2, 4, 'The sample test needs a key for each side.'], [3, 4, 'The sample test runs the converter.'],
        [3, 5, 'The error log records what the converter rejects.'], [4, 6, 'The live link opens only after the sample test passes.'], [5, 6, 'The live link opens only with the error log on.'], [6, 7, 'The first day is watched once the link is live.']] },
    bu_tower: { scenarios: ['Build a practice service for every citizen of a city.', 'Build the practice election results service.', 'Build a practice news service for the whole republic.'],
      steps: [['measure the expected load', 'expected load'], ['choose the servers', 'servers'], ['set up the database cluster', 'cluster'], ['build the api', 'api'], ['add the cache layer', 'cache'], ['add the load balancer', 'balancer'], ['build the pages', 'pages'], ['run the load test', 'load test'], ['open it to all citizens', 'citizens']],
      links: [[0, 1, 'The servers are chosen to carry the expected load.'], [1, 2, 'The database cluster runs on the chosen servers.'], [2, 3, 'The api reads from the database cluster.'], [3, 4, 'The cache layer keeps answers from the api.'], [1, 5, 'The load balancer spreads requests over the chosen servers.'],
        [3, 6, 'The pages call the api.'], [4, 7, 'The load test needs the cache layer in place.'], [5, 7, 'The load test goes through the load balancer.'], [6, 7, 'The load test clicks through the pages.'], [7, 8, 'The citizens are let in only after the load test passes.']] },
    bu_x_house: { scenarios: ['Build a small practice sign-up service.', 'Build a practice survey service.', 'Build a practice lost-and-found service.'],
      steps: [['pick the storage', 'storage'], ['write the api', 'api'], ['write the tests', 'tests'], ['build the form page', 'form'], ['go online', 'online'], ['collect the first feedback', 'feedback']],
      links: [[0, 1, 'The api saves into the storage.'], [1, 2, 'The tests call the api.'], [1, 3, 'The form page sends to the api.'], [2, 4, 'The service goes online only when the tests pass.'], [3, 4, 'The service goes online with its form page.'], [4, 5, 'The feedback comes once the service is online.']] },
    fa_season: { scenarios: ['One season of growing a practice training set for the clinic agents.', 'Grow a practice training set for the translation agents.', 'Grow a practice training set for the support desk agents.'],
      steps: [['collect raw examples', 'raw'], ['write the seed examples', 'seed'], ['grow new examples from the seeds', 'grow'], ['remove duplicates', 'duplicates'], ['check the labels', 'labels'], ['split off the test set', 'test set'], ['train on the batch', 'train'], ['score on the test set', 'score']],
      links: [[1, 2, 'New examples grow from the seed examples.'], [0, 3, 'The duplicates are removed from the raw examples.'], [2, 3, 'Grown examples often repeat, so the duplicates are removed after they grow.'], [3, 4, 'The labels are checked once the duplicates are gone.'],
        [4, 5, 'The test set is split off only after the labels are checked.'], [5, 6, 'Training must never see the test set, so the test set is split off first.'], [6, 7, 'The score comes after training.']] },
    fa_x_season: { scenarios: ['A practice harvest of training data.', 'Refresh the practice data of the weather agents.', 'Refresh the practice data of the news agents.'],
      steps: [['gather the examples', 'gather'], ['drop stale examples', 'stale'], ['drop duplicates', 'duplicates'], ['rotate in fresh examples', 'rotate'], ['label the rest', 'label'], ['train', 'train'], ['store the batch with its date', 'store']],
      links: [[0, 1, 'Stale examples are dropped from what was gathered.'], [0, 2, 'Duplicates are dropped from what was gathered.'], [1, 3, 'Fresh examples rotate in where stale ones were dropped.'], [2, 4, 'Only examples without duplicates are labelled.'],
        [3, 4, 'The fresh examples that rotate in are labelled too.'], [4, 5, 'Training needs every example labelled.'], [4, 6, 'The batch is stored once every example is labelled.']] },
    pm_order: { scenarios: ['Order the steps of a practice project.', 'Order the steps of a new practice app for the clinic.', 'Order the steps of a practice website for the library.'],
      steps: [['ask the users what they need', 'users'], ['write the plan', 'plan'], ['get the budget', 'budget'], ['hire the team', 'hire'], ['build', 'build'], ['test', 'test'], ['release', 'release']],
      links: [[0, 1, 'The plan is written from what the users need.'], [1, 2, 'The budget is asked for with the plan.'], [2, 3, 'The team is hired with the budget.'], [3, 4, 'The hired team does the build.'], [4, 5, 'You can only test what you build.'], [5, 6, 'The release comes after the test passes.']] },
    pm_x_order: { scenarios: ['A practice app project.', 'A practice game for the school.', 'A practice tool for the city hall.'],
      steps: [['ask the users', 'ask'], ['sketch the screens', 'sketch'], ['build', 'build'], ['try it with users', 'try'], ['fix what failed', 'fix'], ['write the help page', 'help'], ['release', 'release']],
      links: [[0, 1, 'The sketch follows what the users asked for.'], [1, 2, 'The build follows the sketch.'], [2, 3, 'The users try the build.'], [3, 4, 'You fix what failed when the users try it.'], [1, 5, 'The help page shows the sketched screens.'], [4, 6, 'The release comes after the fixes.'], [5, 6, 'The release needs the help page.']] },
  };
}
function startThree() { return new Set(['pharmacist', 'tax_officer', 'accountant', 'financial_auditor', 'shopkeeper', 'reporter', 'news_editor', 'translator', 'researcher', 'support_agent']); }
