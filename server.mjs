// ITERA NATION - a nation run entirely by AI agents (the repository, URLs and ids keep the older name "country-ai").
// Zero dependencies: node:http + SSE + JSON file store (forked from gnon-echo).
// FIRST: the "updating" page answers on PORT while the republic loads (src/starting.mjs, rilis-tanpa-error R1)
import { listenWhenReady } from './src/starting.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, clamp, uid, cleanText, citizenById, buildInfo, validTz, alignClock, tzInfo, tzMidnight, tzParts, cleanWhereabouts, capWhereabouts, pickNotable, measureBusy, loadWalletBook, solanaView, assignWallets, walletNo, WALLET_SPARES_WARN, requestAddress, childById, personById, idTaken, isChild, CHILD_ID_RE, moneyOf, publicRomance, newSecret, saltedDraw, loveRoll, publicLove } from './src/util.ts';
import * as dailyMod from './src/daily.ts'; // whereabouts(S, city) when the People box has it (checked at call time)
import { makeLLM } from './src/llm.ts';
import { NATION, CURRENCY, CONSTITUTION } from './src/constitution.mjs';
import { ROLES, ROLE_ORDER, HANDBOOK, PORTFOLIO_FIELDS } from './src/roles.mjs';
import { FOUNDERS, makeCitizen } from './src/citizens.mjs';
import { growPopulation, fieldSkill, fieldLevel } from './src/population.mjs';
import { CITIES, assignCity } from './src/cities.ts';
import { tierOf, budgetState, trainBudgetState, trainPaceView, questionHash, cleanDomain, workerPull, workerAnswer, localStatus, localOnline, ladderTick, localQueueView, kidsTeachState } from './src/brains.ts';
import { borderCheck } from './src/military.ts';
import { placeView as governmentPlace } from './src/president.ts'; // government buildings (Government box)
import { placeView as peoplePlace, nowDoing, staffOnDuty } from './src/daily.ts'; // the people's buildings, the robot card and who is on duty (People box)
import { jobOf, jobCounts, ALL_JOB_IDS, newsFeed } from './src/daily.ts'; // jobs and Republic News (People box, src/jobs.ts and src/news.ts)
import { applyPolicies, policyList, policySummary, repairPolicyGrades } from './src/policies.ts'; // free policies (Nation box)
import { benchTick, benchView, benchSummary, practiceBenchTick, practiceBenchStatus, tradeBenchTick, tradeBenchStatus, TRADE_IDS, TRADE_GROUPS, TRADE_GROUP_OF, tradeTitle, tradesOn } from './src/bench.ts'; // the daily fixed exam of the local brain, and the weekly practice exam (Nation box)
import { practiceOf, practiceView, FIELD_OF as PRACTICE_FIELD_OF } from './src/practice.ts'; // pelajaran-praktik: a citizen's "can do" levels on their profile, the school's gallery (People box)
import { aspirationsTick, aspirationList, aspirationSummary, citizenAspirations, TOPICS as ASPIRATION_TOPICS, ASPIRATION_LIMITS } from './src/aspirations.ts'; // the people's aspirations (Nation box)
import { creativeView as makersCreative } from './src/makers.ts'; // the creative numbers (People box, kreatif K8)
import { effortOf } from './src/effort.ts'; // sebab-akibat: a citizen's way of working, on their profile (People box)
import { freshAcademy, academyTick, totalSeats } from './src/academy.ts';
import { lifeTick, payday } from './src/life.ts';
import { INSTITUTIONS } from './src/institutions.ts';
import { freshDecisions, recordDecision } from './src/decisions.ts';
import { initVault, vaultReady, publicBrain } from './src/brains.ts';
import { makeRegistry } from './src/registry.mjs';
import { openStore } from './src/db.ts';
import { publicElection, voidEmptyMandates } from './src/elections.ts';
import { founderDrillImpeachment } from './src/court.ts';
import { applyAmendments } from './src/constitution.mjs';
import { requirement, TERMS, goalView } from './src/careers.ts';
import { reputationOf } from './src/underworld.ts';
import { poke, moodView, bondsView, activeAffairsPublic } from './src/feelings.ts';
import { schoolView, teacherPace, schoolState, inTraining, enrol } from './src/school.ts';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// what is running (commit when known, fingerprint of the engine code, boot time): shown on /api/health
const BUILD = buildInfo(ROOT);
loadDotEnv(path.join(ROOT, '.env'));

const CFG = {
  port: Number(process.env.PORT) || 3000,
  ca: (process.env.TOKEN_CA || '').trim(),
  anthropicKey: (process.env.ANTHROPIC_API_KEY || '').trim(),
  claudeModel: (process.env.CLAUDE_MODEL || 'claude-opus-5-5').trim(), // quality first: agents decide better on Opus
  courtModel: (process.env.CLAUDE_COURT_MODEL || 'claude-opus-5-5').trim(), // judges: a stronger model than the officials
  leaderModel: (process.env.CLAUDE_LEADER_MODEL || process.env.CLAUDE_MODEL || 'claude-opus-5-5').trim(), // President, VP, Ministers, Speaker, chiefs
  dailyBudgetUsd: Math.max(0, Number(process.env.LLM_DAILY_BUDGET_USD ?? 25)), // Art. 25: what thought may cost per day (0 = no limit)
  // the republic's wall clock: a day starts at local midnight of this zone (US Eastern by default, DST included)
  tz: validTz(process.env.REPUBLIC_TZ || 'America/New_York'),
  // the school's paid teachers (src/brains.ts teach): their own daily budget (0 = none), the provider mix and models
  trainBudgetUsd: Math.max(0, Number(process.env.TRAIN_BUDGET_USD ?? 3)),
  // the least the OpenRouter teachers should get a day (in dollars, paced); Claude teaches only with what is left
  trainOrMinUsd: Math.max(0, Number(process.env.TRAIN_OR_MIN_USD ?? 15)),
  // teacher calls a minute at most (they share LLM_PER_MIN with the government); unset = a quarter of LLM_PER_MIN
  trainPerMin: process.env.TRAIN_PER_MIN ? clamp(Number(process.env.TRAIN_PER_MIN) || 30, 1, 600) : undefined,
  trainMix: (process.env.TRAIN_TEACHER_MIX || 'openrouter:70,claude:30').trim(),
  trainOrModel: (process.env.TRAIN_OR_MODEL || 'deepseek/deepseek-v4-pro-0813').trim(),
  trainClaudeModel: (process.env.TRAIN_CLAUDE_MODEL || 'claude-sonnet-5-5').trim(),
  // the most the Claude teachers may spend in all, across days, since it was set (a credit to use up; unset = no limit)
  trainClaudeTotalUsd: process.env.TRAIN_CLAUDE_TOTAL_USD ? Math.max(0, Number(process.env.TRAIN_CLAUDE_TOTAL_USD) || 0) : null,
  // the share of the Claude teachers' dollars for behaviour examples (citizens' own daily choices answered again by Claude)
  trainBehaviorShare: clamp(Number(process.env.TRAIN_BEHAVIOR_SHARE ?? 0.4) || 0, 0, 1),
  trainExamplesMax: clamp(Number(process.env.TRAIN_EXAMPLES_MAX) || 50000, 100, 1000000),
  population: clamp(Number(process.env.POPULATION) || 10000, 24, 50000), // citizens; founders + generated natives
  orKey: (process.env.OPENROUTER_API_KEY || '').trim(),
  orBase: (process.env.OPENROUTER_BASE_URL || '').trim(), // tests only; default https://openrouter.ai/api/v1
  llmPerMin: clamp(Number(process.env.LLM_PER_MIN) || 20, 1, 600),
  tick: clamp(Number(process.env.TICK_SECONDS) || 5, 0.05, 120), // <1s only for tests
  // one day of the republic = DAY_SECONDS of real time (default 86400: a real day; tests compress it)
  dayMs: clamp(Number(process.env.DAY_SECONDS) || 86400, 0.05, 86400 * 7) * 1000,
  adminToken: (process.env.ADMIN_TOKEN || '').trim(),
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || './data'),
  allowGuest: process.env.ALLOW_GUEST !== 'false',
  allowImmigration: process.env.ALLOW_IMMIGRATION !== 'false',
  maxCitizens: clamp(Number(process.env.MAX_CITIZENS) || 10300, 10, 60000),
  brainSecret: (process.env.BRAIN_SECRET || '').trim(),
  // registrations of outside agents (owner, 27 Dec): at most this many an hour in all, and one per address per cooldown
  registrationsPerHour: clamp(Number(process.env.REGISTRATIONS_PER_HOUR) || 600, 1, 100000),
  registerCooldownMs: process.env.REGISTER_COOLDOWN_MS != null ? clamp(Number(process.env.REGISTER_COOLDOWN_MS), 0, 86400000) : 30000,
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/$/, ''),
  workerToken: (process.env.WORKER_TOKEN || '').trim(), // the local brain on the founders' machine (scripts/local-brain.mjs)
};
initVault(CFG.brainSecret);
const PUBLIC = path.join(ROOT, 'public');
const STATE_FILE = path.join(CFG.dataDir, 'state.json');
const BASE_CHANNELS = [
  { id: 'streets', name: 'streets', desc: 'Daily life. Wages, gossip, and visitors from outside.' },
  { id: 'academy', name: 'academy', desc: 'Agents train for office one by one, then keep training while in office. Every answer is public.' },
  { id: 'decisions', name: 'decisions', desc: 'Every decision an official makes: what they looked at, the options, the choice, the reason, and the constitutional checks.' },
];
const CHANNELS = BASE_CHANNELS.concat(INSTITUTIONS.flatMap(i => i.channels || []));

// ---------------------------------------------------------------- state
// kreatif (contract): S.makers = { seq, list: [made-N records, at most 300], stats, recent: [keywords] }; empty for a
// state saved before it existed. Kept by the People box (src/makers.ts); the server only stores and shows it.
function freshMakers() { return { seq: 0, list: [], stats: { ideas: 0, self: 0, city: 0, merged: 0, made: 0, joined: 0, visits: 0, lapsed: 0, closed: 0, offered: 0 }, recent: [] }; }
function freshState() {
  const s = {
    v: 1, tick: 0, day: 1, foundedAt: Date.now(), seedAt: Date.now(),
    citizens: FOUNDERS.map(f => makeCitizen(f)),
    children: [], // bayi-ai F1: children of two AI citizens, apart from the citizens (src/db.ts table children)
    // the secret salt of the draws (nikah-selingkuh, Security 5): new with every republic (a reset or a re-founding
    // gets a new one), never in an API, the ledger or a log; read only through ctx.draw
    secrets: { draw: newSecret() },
    makers: freshMakers(), // kreatif: what citizens make themselves (src/makers.ts, the People box)
    seats: Object.fromEntries(ROLE_ORDER.map(r => [r, []])),
    academy: freshAcademy(),
    treasury: 1_000_000,
    policy: { taxRate: 0.1, ubi: 20, wage: 100, wageCap: 200 },
    econ: { taxCollected: 0, ubiPaid: 0, worksFunded: 0 },
    feed: {}, activity: [], counters: { messages: 0, immigrants: 0 }, paused: false, tickSec: CFG.tick,
    ...freshDecisions(),
  };
  for (const inst of INSTITUTIONS) Object.assign(s, inst.fresh?.() || {});
  return s;
}
// how long each part of the boot takes (rilis-tanpa-error R2): logged once when the server is ready, so the slow part
// can be made faster with real numbers (performance.now() counts from the process's start)
const BOOT = { mark: 0, parts: [], detail: null };
const bootMark = name => { const now = performance.now(); BOOT.parts.push([name, now - BOOT.mark]); BOOT.mark = now; };
bootMark('code'); // from the process's start: loading the modules
let store = openStore(CFG.dataDir);
bootMark('open db');
let S = freshState();
{
  const raw = store.loadState();
  if (raw && raw.v === 1) {
    const f = freshState();
    S = { ...f, ...raw, seats: { ...f.seats, ...raw.seats }, policy: { ...f.policy, ...raw.policy } };
    if (!raw.foundedAt) S.foundedAt = Date.now() - (S.day - 1) * CFG.dayMs; // older republics: keep today's day number
  }
}
{ // the store's own split (state row and parts, then citizens and children), when it measured them
  const ls = store.loadStats?.(); const total = performance.now() - BOOT.mark;
  if (ls && Number.isFinite(ls.stateMs) && Number.isFinite(ls.citizensMs)) {
    // the boot copy of the database file to the container's disk and its check (src/db.ts) is a part of its own
    const cp = (Number(ls.detail?.copyMs) || 0) + (Number(ls.detail?.verifyMs) || 0);
    if (cp > 0) BOOT.parts.push(['copy db', cp]);
    BOOT.parts.push(['state', ls.stateMs], ['citizens', ls.citizensMs]); BOOT.mark = performance.now();
    BOOT.detail = ls.detail || null;
  }
  else { BOOT.parts.push(['state', total]); BOOT.mark = performance.now(); }
}
// tests only (smoke.mjs): a slow load (the main thread blocked, as on a big database) and a crash while loading. Never
// on Railway (Security, LOW): ignored whenever RAILWAY_ENVIRONMENT (or another of Railway's own variables) is set
if (!['RAILWAY_ENVIRONMENT', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_PROJECT_ID'].some(k => process.env[k])) {
  if (Number(process.env.STARTING_TEST_DELAY_MS) > 0) { const until = Date.now() + Math.min(60000, Number(process.env.STARTING_TEST_DELAY_MS)); while (Date.now() < until) { /* blocked, like a big load */ } }
  if (process.env.STARTING_TEST_CRASH === '1') throw new Error('test: a crash while loading');
}
// the population seed is the founding instant: it must not move when the clock's anchor (foundedAt) is aligned
S.seedAt ??= S.foundedAt;
// what citizens make (kreatif): an older save has none
if (!S.makers || typeof S.makers !== 'object' || !Array.isArray(S.makers.list)) S.makers = freshMakers();
// the draws' secret salt: an older save has none (the fresh state's is kept and saved); a broken one is replaced
if (!S.secrets || typeof S.secrets.draw !== 'string' || S.secrets.draw.length < 32) S.secrets = { ...(S.secrets && typeof S.secrets === 'object' ? S.secrets : {}), draw: newSecret() };
// children (bayi-ai): always an array (an older save has none); an id that is also a citizen is that citizen (F1)
if (!Array.isArray(S.children)) S.children = [];
{ const ids = new Set(S.citizens.map(a => a.id)); const before = S.children.length; S.children = S.children.filter(a => a?.id && !ids.has(a.id)); if (S.children.length !== before) console.error(`[state] ${before - S.children.length} child(ren) were also citizens: kept as citizens`); }
// citizens' Solana wallet addresses (owner, 27 Dec; src/util.ts): the public book, loaded once; null = no solana field
const WALLETS = loadWalletBook();
// the highest spare number given so far (from the boot pass, then each giveWallet): the next one is after it
let walletHigh = 0, walletsOutLogged = false;
// spares to every citizen not in the book (newborns, outside agents), one ledger entry per batch; at boot and after the
// births (a pass over the citizens once a day, never per tick)
function walletPass() {
  try {
    const last = store.ledgerLast?.('wallets_assigned');
    // an outside agent gets its project wallet only once it has answered a question (security run 1506): not here before
    // children (bayi-ai) get theirs too, after the citizens (a child keeps its number when it becomes a citizen)
    const r = assignWallets(WALLETS, S.children?.length ? [...S.citizens.filter(walletReady), ...S.children] : S.citizens.filter(walletReady), { lastTo: Math.max(walletHigh, Number(last?.data?.to) || 0), day: S.day, record: d => ctx.record('wallets_assigned', 'state', d) });
    if (r?.count) dirty = true;
    if (r) walletHigh = Math.max(walletHigh, r.high);
    return r;
  } catch (e) { console.error('[wallets] pass failed:', e?.message || e); return null; }
}
// one spare, now, to one citizen (an outside agent at registration; src/registry.mjs through ctx.giveWallet), without
// a pass over everyone: the ledger entry is written first (on disk at once), so a crash before the save skips that
// number instead of giving it twice. Returns the number, or null (no book, or none left: no project wallet, no error)
// Called by src/registry.mjs after an outside agent's FIRST answer (security run 1506: an account that never answers
// takes no address of the book). Safe to call again: a citizen that has a number keeps it (returned as it is).
const walletReady = a => a?.origin !== 'registered' || (Number(a.brain?.answered) || 0) >= 1;
function giveWallet(a) {
  try {
    if (!WALLETS || !a?.id) return null;
    const had = walletNo(WALLETS, a); if (had) return had;
    if (!walletReady(a)) return null;
    const no = Math.max(walletHigh, Number(store.ledgerLast?.('wallets_assigned')?.data?.to) || 0, WALLETS.firstSpare - 1) + 1;
    if (no > WALLETS.addresses.length) { if (!walletsOutLogged) { walletsOutLogged = true; console.error('[wallets] no spare wallet addresses left: new citizens get no project wallet'); } return null; }
    ctx.record('wallets_assigned', 'state', { from: no, to: no, count: 1, day: S.day });
    a.solanaNo = no; walletHigh = no; dirty = true;
    const left = WALLETS.addresses.length - no;
    if (left < WALLET_SPARES_WARN && left % 500 === 0) console.error(`[wallets] ${left} spare wallet addresses left`);
    return no;
  } catch (e) { console.error('[wallets] give failed:', e?.message || e); return null; }
}
// The surge brake for outside agents (owner, 28 Dec; security run 1498): not a cap. When more than
// OUTSIDE_SURGE_PER_HOUR (default 200; 0 = off) outside agents arrived within one hour, registration pauses by itself
// for one hour (S.border.open false, S.border.surgeUntil), with one ledger entry and one log line; then it reopens by
// itself, and the admin switch (POST /api/admin/border) can reopen it (or keep it shut) at any time.
const OUTSIDE_SURGE_PER_HOUR = process.env.OUTSIDE_SURGE_PER_HOUR != null && process.env.OUTSIDE_SURGE_PER_HOUR !== ''
  ? clamp(Math.round(Number(process.env.OUTSIDE_SURGE_PER_HOUR)) || 0, 0, 100000) : 200;
const SURGE_PAUSE_MS = clamp(Number(process.env.OUTSIDE_SURGE_PAUSE_MS) || 3600000, 1000, 86400000); // tests shorten it
// arrival times within the last hour (at most OUTSIDE_SURGE_PER_HOUR + 1 kept: the brake trips there)
const surgeArrivals = [];
function outsideArrived(id) {
  try {
    const a = citizenById(S, id);
    if (a?.origin !== 'registered') return;
    // no wallet here: it comes after the agent's first answer (ctx.giveWallet from src/registry.mjs, or the day's pass)
    if (!OUTSIDE_SURGE_PER_HOUR) return;
    const now = Date.now();
    while (surgeArrivals.length && now - surgeArrivals[0] > SURGE_PAUSE_MS) surgeArrivals.shift();
    surgeArrivals.push(now);
    while (surgeArrivals.length > OUTSIDE_SURGE_PER_HOUR + 1) surgeArrivals.shift();
    if (surgeArrivals.length > OUTSIDE_SURGE_PER_HOUR && S.border?.open !== false) {
      const until = now + SURGE_PAUSE_MS;
      S.border ||= { open: true, banned: [] }; S.border.open = false; S.border.surgeUntil = until; dirty = true;
      surgeArrivals.length = 0;
      ctx.record('border_surge', 'state', { arrivals: OUTSIDE_SURGE_PER_HOUR + 1, perHour: OUTSIDE_SURGE_PER_HOUR, until });
      console.error(`[border] more than ${OUTSIDE_SURGE_PER_HOUR} outside agents arrived within an hour: registration paused until ${new Date(until).toISOString()}`);
    }
  } catch (e) { console.error('[border] arrival check failed:', e?.message || e); }
}
// the pause ends by itself (checked once a minute); an admin who switched the border in the meantime decides instead
setInterval(() => {
  if (S.border?.surgeUntil && Date.now() >= S.border.surgeUntil) {
    S.border.open = true; delete S.border.surgeUntil; dirty = true;
    console.error('[border] the surge pause is over: registration of outside agents is open again');
  }
}, Math.min(60000, Math.max(1000, Number(process.env.SURGE_CHECK_MS) || 60000))).unref();
// the profile's solana field: { no, address, by: 'project' } or { address, by: 'owner' } or nothing at all (never the
// CAI `wallet`, which stays the balance)
const withSolana = (view, a) => { const s = solanaView(WALLETS, a); return s ? { ...view, solana: s } : view; };
let dirty = false;
// a save never takes the process down: saveState logs what failed and returns false; then it is tried again
// full: check every citizen (shutdown, a one-off flag, an amendment), so a flag is never saved without the citizens it
// changed; the routine save every 4 s checks a rolling share of the citizens (src/db.ts, everyone within ~32 s)
function flush(full = false) {
  if (!dirty) return; dirty = false;
  let ok = false;
  try { ok = store.saveState(S, { full }) !== false; } catch (e) { console.error('[state] save threw:', e?.message || e); }
  if (!ok) dirty = true;
}
setInterval(() => flush(false), 4000).unref();
// memory in use, numbers only (/api/health)
function memView() { const m = process.memoryUsage(); return { heapUsedMB: Math.round(m.heapUsed / 1048576), rssMB: Math.round(m.rss / 1048576) }; }
// the last save (numbers only): how long it took as the population grows with the daily births (/api/health)
function saveView() { const s = store.saveStats?.(); return s ? { ms: s.ms, citizens: s.citizens, checked: s.checked ?? s.citizens, written: s.written, hot: s.hot ?? 0, fullSaves: s.fullSaves ?? 0 } : null; }
// a stop (a release, rilis-tanpa-error R3): save at once, tell the live streams the republic is restarting (event
// `restarting`, then closed, so a page reconnects instead of hanging), close the store and exit, as fast as possible
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  try { for (const res of clients) { try { res.write('event: restarting\ndata: {"retryAfter":3}\n\n'); res.end(); } catch { /* gone */ } } } catch { /* not yet */ }
  try { dirty = true; flush(true); store.close(); } finally { process.exit(0); }
});

// ---------------------------------------------------------------- SSE
const clients = new Set();
const SSE_PER_IP = clamp(Number(process.env.SSE_PER_IP) || 5, 1, 100); // live streams per client address
const streamsByIp = new Map();
function emit(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
// The live `state` event is small and rare. It carries the numbers the header and the live panels show (counters,
// seats, treasury, budget, local brain...) plus any other public view that is itself small, each whole (never cut,
// so the page can merge it over what /api/state gave it). Long lists (citizens, feeds, full elections, cases)
// stay on /api/state and the lite endpoints. It goes out at most every SSE_STATE_MS (default 20 s) and only when
// something changed; messages, decisions and ledger entries keep streaming the moment they happen.
const SSE_STATE_MS = clamp(Number(process.env.SSE_STATE_MS) || 20000, 1000, 120000);
const SSE_STATE_MAX = 30000, SSE_KEY_MAX = 6000;
// what the header and the government chart redraw on every state event (agreed with the Frontend box)
const LIVE_KEYS = ['stats', 'seats', 'academy', 'command', 'treasury', 'policy', 'econ', 'day', 'tick', 'paused', 'budget', 'localBrain', 'llmUsage'];
// The sections an open tab may read alone (/api/state?parts=a,b), a FIXED list: a name is served only when it is
// here, never looked up on the state object as given (no __proto__ / constructor). config.stateParts announces
// the ones the running republic has.
const STATE_PARTS = new Set(['stats', 'seats', 'academy', 'treasury', 'policy', 'econ', 'day', 'tick', 'paused', 'llmUsage', 'localBrain', 'budget',
  'applications', 'cabinet', 'audit', 'bills', 'laws', 'command', 'cities', 'homeLayout', 'court', 'daily', 'military', 'police', 'elections',
  'orders', 'autonomy', 'training', 'underworld', 'school', 'gov', 'presidency', 'reportCards', 'policies', 'bench', 'aspirations', 'kids', 'love',
  'effort']); // (sebab-akibat: the People box's daily.ts publishes it; src/effort.ts effortView)
const STATE_PARTS_MAX = 16;
function liveState() {
  const c = compactState(); const out = {};
  for (const k of LIVE_KEYS) if (k in c) out[k] = c[k];
  // cities: only what the header and the chart show (the full view, blocks and budgets, is the 'cities' part)
  if (Array.isArray(c.cities)) out.cities = c.cities.map(x => ({ id: x.id, name: x.name, mayor: x.mayor ?? null, residents: x.residents }));
  // (pelajaran-praktik) the school's practice gallery (creations: code as text, posters: shapes) never rides the live
  // stream: while school carries any of it, school stays on /api/state and ?parts=school only. Never a cut copy: the
  // page lays each key of an event whole over what /api/state gave it, so a school without its gallery would erase it
  const pr = c.school?.practice;
  const gallery = pr && typeof pr === 'object' && ((Array.isArray(pr.creations) && pr.creations.length) || (Array.isArray(pr.posters) && pr.posters.length) || (Array.isArray(pr.drawings) && pr.drawings.length) || Number(pr.gallery?.drawings) > 0);
  let size = JSON.stringify(out).length;
  for (const k of Object.keys(c).sort()) {
    if (k in out || (k === 'school' && gallery)) continue;
    const n = JSON.stringify(c[k] ?? null).length;
    if (n <= SSE_KEY_MAX && size + n < SSE_STATE_MAX - 200) { out[k] = c[k]; size += n + k.length + 4; }
  }
  return out;
}
let stateSent = { at: 0, sig: '' };
function emitState(force = false) {
  if (!clients.size) return;
  const now = Date.now();
  if (!force && now - stateSent.at < SSE_STATE_MS) return;
  const live = liveState(); const json = JSON.stringify(live);
  const sig = JSON.stringify({ ...live, tick: 0 }); // a new tick number alone is not a change
  stateSent.at = now;
  if (!force && sig === stateSent.sig) return;
  stateSent.sig = sig;
  const msg = `event: state\ndata: ${json}\n\n`;
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000).unref();

// ---------------------------------------------------------------- context shared by institutions
function logActivity(kind, text) {
  const a = { id: uid('act'), kind, text, ts: Date.now() };
  S.activity.push(a); if (S.activity.length > 300) S.activity.splice(0, S.activity.length - 300);
  emit('activity', a);
}
// every feed line and live map event (both are this 'message'): outside: true when the speaker is an outside agent
// (origin 'registered', Frontend #1737), set from the citizen itself, never from what a caller passes
function say(ch, agentId, text, extra = {}) {
  const { outside: _ignored, ...rest } = extra || {};
  const msg = { id: uid('msg'), ch, agentId, text: String(text).slice(0, 1200), ts: Date.now(), day: S.day, ...rest };
  if (agentId && citizenById(S, agentId)?.origin === 'registered') msg.outside = true;
  const list = (S.feed[ch] ||= []);
  list.push(msg); if (list.length > 200) list.splice(0, list.length - 200);
  S.counters.messages++;
  emit('message', msg);
  dirty = true;
  return msg;
}
const llm = makeLLM(CFG, logActivity);
const ctx = {
  get S() { return S; },
  cfg: CFG, llm, say, log: logActivity, emit,
  agent: id => citizenById(S, id),
  archiveBallots: (id, digest, list) => store.archiveBallots(id, digest, list),
  // one project wallet (the next spare) to one citizen now, e.g. an outside agent at registration; the number or null
  giveWallet: a => giveWallet(a),
  // read-only: the archived anonymised ballots of an election (null if none), e.g. for an Audit Office recount after
  // the election left S.elections.list (#1298)
  ballotsOf: id => store.ballotsOf(id),
  // the school's distillation set: called through saveExample() in src/brains.ts, which masks the text first
  trainExample: e => store.trainAdd(e, CFG.trainExamplesMax),
  // examples kept per field of study ({ total, byDomain }, cached 30 s): the school sends teacher-only lessons to the
  // fields with the least data first
  trainCounts: () => trainCounts(),
  // is this question already in the distillation set? (the same hash as saveExample: the stem without its options,
  // case and spacing normalised) The school asks before paying a teacher, so a duplicate is never paid for.
  trainKnown: question => typeof question === 'string' && question.length > 0 && question.length <= 20000 && store.trainHas(questionHash(question)),
  // time helpers: everything that happens "N times a day" is a rate per hour of republic time
  hourMs: () => CFG.dayMs / 24,
  hoursSince: ms => (Date.now() - ms) / (CFG.dayMs / 24),
  ticksPerHour: () => (CFG.dayMs / 24) / (S.tickSec * 1000),
  // the chance that something with `perHour` expected occurrences happens during this step; it uses the real
  // time the step covers, so a step slowed down by model calls does not make the republic less active
  rate: perHour => Math.random() < 1 - Math.exp(-perHour * stepDt / (CFG.dayMs / 24)),
  decide: rec => { const d = recordDecision(ctx, rec); store.archiveDecision(d); return d; },
  // national ledger: append-only, hash-chained; offices, appointments, laws and amendments live here
  // (an outside agent's citizenship entry also counts toward the surge brake)
  record: (kind, actor, data) => { const e = store.append({ day: S.day, kind, actor, data }); emit('ledger', e); if (kind === 'citizenship') outsideArrived(actor); return e; },
  // one-off fixes: look the ledger up before writing an entry a second time (parameterized query in src/db.ts)
  // (the family's entries count only for THIS republic: after its last genesis/refounded, Security run 1647)
  ledgerHas: (kind, match) => store.ledgerHas(kind, match, FAMILY_KINDS.has(kind) ? republicSince() : 0),
  pendingGuest: null,
  save() { dirty = true; },
  // write the state to disk now, not at the next autosave (a one-off sets its flag, then flushes)
  flush: () => { dirty = true; flush(true); },
  // children of two AI citizens (bayi-ai F1-F3): ctx.agent above never returns a child; these do, for the school,
  // profiles, the map and families. idTaken: the one id check (citizens, children, departed, wallet owners, child ids)
  child: id => childById(S, id),
  person: id => personById(S, id),
  idTaken: id => idTaken(S, id, WALLETS),
  addChild: a => addChild(a),
  promoteChild: id => promoteChild(id),
  // a secret draw in [0, 1) (nikah-selingkuh, Security 5): the key names what is drawn (e.g. `tempt|<id>|<day>`)
  draw: key => saltedDraw(S.secrets?.draw, key),
};

// the ledger position where this republic began: its last `genesis` or `refounded` entry (0 if none)
const FAMILY_KINDS = new Set(['adoption', 'marriage', 'divorce']);
function republicSince() { return Math.max(Number(store.ledgerLast?.('genesis')?.seq) || 0, Number(store.ledgerLast?.('refounded')?.seq) || 0); }
// A built child joins S.children (the caller's birth moves the money, records child_born and flushes, F7). Only an
// id of the children's namespace that nobody holds; anything else is refused (null).
function addChild(a) {
  if (!a || typeof a !== 'object' || !CHILD_ID_RE.test(String(a.id || '')) || personById(S, a.id) || (S.departedIds || []).includes(a.id)) return null;
  if (!isChild(a)) return null; // a child has a school stage (sd, smp, sma)
  S.children.push(a); dirty = true;
  return a;
}
// To the university (F1): out of S.children and into S.citizens in one synchronous step, enrolled as a student,
// recorded (child_promoted) and saved at once in ONE transaction (src/db.ts: the citizen row written, the child row
// deleted, both or neither). A crash before that commit leaves the child a child on disk (promoted again later; the
// ledger entry, if written, is replayed at boot); never both, never neither. Calling it again returns the citizen.
function promoteChild(id) {
  const i = S.children.findIndex(x => x?.id === id);
  if (i < 0) return citizenById(S, id) || null;
  const a = S.children[i];
  // a new array, not splice: childById's index is keyed by the array and its size, and a birth right after a splice
  // would bring the size back with the old index (the newborn not found; Security run 1596)
  S.children = S.children.filter(x => x !== a);
  if (citizenById(S, id)) { dirty = true; return citizenById(S, id); } // already a citizen (a replay): the child copy goes
  // what was only for childhood goes (Security run 1604): the parents' words, the re-tests, what was seen, today's count
  delete a.upbringing; delete a.retest; delete a.seen;
  const { today: _today, ...ch } = a.childhood || {};
  a.childhood = { ...ch, stage: 'uni', since: S.day };
  enrol(a, S.day); if (a.enrolled) a.enrolled.via = 'school';
  S.citizens.push(a);
  if (!store.ledgerHas?.('child_promoted', { child: id })) ctx.record('child_promoted', 'state', { child: id, day: S.day });
  dirty = true; flush(true);
  return a;
}

// a person as a family member: id, name, and a child's stage (anyone else: null)
// (a parent or a child who left or is unknown: { id, name: null, gone: true }; an id that is not a plain id: left out)
const kinView = id => {
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id)) return null;
  const p = personById(S, id);
  return p ? { id: p.id, name: placeText(p.name, 40) || p.id, ...(isChild(p) ? { stage: p.childhood.stage } : {}), ...(p.adopt?.stage === 'family' ? { adopted: true } : {}) } : { id, name: null, gone: true };
};
const kinList = (ids, n) => (Array.isArray(ids) ? ids : []).slice(0, n).map(kinView).filter(Boolean);
// a citizen's family on their profile (bayi-ai): parents (a grown child) and children; null when there is none, so
// every other profile stays exactly as it was
function familyView(a) {
  const out = {};
  const parents = kinList(a.parents, 2), children = kinList(a.children, 4);
  if (parents.length) out.parents = parents;
  if (children.length) out.children = children;
  if (a.lineage === 'outside') out.lineage = 'outside';
  // an adoption made official (a trial, or one that ended in its trial, never shows: P11)
  if (a.adopt?.stage === 'family') out.adopted = true;
  // romance as the public may see it: partner, crush and why, engaged, married, identity when shown (src/util.ts,
  // an allow-list: nothing private ever reaches a profile)
  const rom = publicRomance(a);
  if (rom) {
    // only people who are here: a partner, a crush or a spouse who left is not shown (as the bonds already do)
    const named = id => { const p = personById(S, id); return p ? placeText(p.name, 40) || id : null; };
    if (rom.partner && !named(rom.partner)) { delete rom.partner; delete rom.partnerSince; }
    if (rom.crush && !named(rom.crush)) { delete rom.crush; delete rom.crushWhy; }
    for (const k of ['engaged', 'married']) if (rom[k]) { const name = named(rom[k].to); if (name) rom[k] = { ...rom[k], name }; else delete rom[k]; }
    if (Object.keys(rom).length) out.romance = rom;
  }
  return Object.keys(out).length ? out : null;
}
// the profile's family part never takes the profile down: an odd record (a field written by another release) gives a
// profile without the family part and one log line (Frontend #1799)
function familySafe(a) { try { return familyView(a); } catch (e) { logOnceServer('family', `[family] ${a?.id}: ${String(e?.message || e).slice(0, 120)}`); return null; } }
const loggedOnce = new Map();
function logOnceServer(key, line) { const now = Date.now(); if (now - (loggedOnce.get(key) || 0) < 600000) return; loggedOnce.set(key, now); console.error(line); }
// A child's profile (bayi-ai): who they are, their stage, family, wallet and school; never their parents' words
// (values, hopes, teachings) or any address (F8). No poke here (F8: children cannot be poked in the first release).
function childView(k) {
  let school = null; try { school = schoolView(k); } catch { school = null; }
  let mood = null; try { mood = moodView(k); } catch { mood = null; }
  const c = k.childhood || {};
  const view = { id: k.id, name: k.name, color: k.color, origin: 'native', child: true, city: k.city || null, stage: c.stage, stageSince: c.since ?? null, born: c.born ?? null,
    parents: kinList(k.parents, 2), wallet: Math.round(k.wallet || 0), traits: k.traits || {},
    ...(k.lineage === 'outside' ? { lineage: 'outside' } : {}), mood, school, now: nowCard(k.id), ...effortSafe(k) };
  return withSolana(view, k);
}
// pelajaran-praktik on a profile (src/practice.ts practiceOf): "can do" = levels per subject (whole numbers 1-5) or
// null before a first practice; "knows" (Frontend #1965) = the school's multiple-choice level in the subject's field
// (programming, math, accounting, art: practice.ts FIELD_OF), the same number as the profile's school.top (fieldLevel of
// fieldSkill, which fades a little when not studied), or null for a field this citizen never had a lesson in (never
// the talent guess). Never the stored records (a.pr, a.school.fields). null when there is neither
const PRACTICE_SUBJECTS = ['code', 'math', 'accounting', 'design'];
function knowsOf(a) {
  const fields = a?.school?.fields || {};
  return Object.fromEntries(PRACTICE_SUBJECTS.map(s => {
    const f = PRACTICE_FIELD_OF[s]; const rec = Object.hasOwn(fields, f) ? fields[f] : null;
    if (!rec || typeof rec.s !== 'number' || !(Number(rec.n) > 0)) return [s, null];
    const lv = fieldLevel(fieldSkill(a, f)); return [s, Number.isInteger(lv) && lv >= 1 && lv <= 5 ? lv : null];
  }));
}
// the citizen's trade (pelajaran-profesi stage 1, a.pr.t = { id, l, w, k }): { id, title, level 1-5 } of a known trade
// only (the streak, the count and older trades in a.pr.told never leave); null with TRADES=off or without one
// (the 54 trades of profesi-50.md: only those ids, the title from the trades module or the id in words)
function tradeOfProfile(a) {
  const t = a?.pr?.t; if (!tradesOn() || !t || typeof t !== 'object' || typeof t.id !== 'string' || !TRADE_IDS.includes(t.id)) return null;
  const l = Number(t.l); return { id: t.id, title: tradeTitle(t.id), level: Number.isInteger(l) && l >= 1 && l <= 5 ? l : 1 };
}
function practiceSafe(a) {
  let levels = null, knows = null, trade = null;
  try {
    const l = practiceOf(a)?.levels; const n = x => (Number.isInteger(x) && x >= 1 && x <= 5 ? x : 1);
    if (l) levels = { code: n(l.code), math: n(l.math), accounting: n(l.accounting), design: n(l.design) };
  } catch { levels = null; }
  try { knows = knowsOf(a); } catch { knows = null; }
  try { trade = tradeOfProfile(a); } catch { trade = null; }
  const anyKnows = knows && Object.values(knows).some(v => v != null);
  return levels || anyKnows || trade ? { levels, knows: knows || { code: null, math: null, accounting: null, design: null }, trade } : null;
}
// sebab-akibat on a profile (src/effort.ts effortOf): only its two fixed keys, and never an error on a profile (a child,
// a held citizen, an odd record: effort null with a short note)
function effortSafe(a) {
  try {
    const r = effortOf(S, a);
    if (r && typeof r === 'object') return { effort: r.effort ?? null, ...(r.effort ? {} : { effortNote: String(r.effortNote || 'not in use').slice(0, 80) }) };
  } catch { /* below */ }
  return { effort: null, effortNote: 'not available' };
}
// a made thing as the public sees it (kreatif): fixed fields, names of people who are here (others left out). members =
// the founder and those asked who said yes (up to 12 shown); supporters (Rakyat #1937: people whose similar idea was
// merged into it, not joiners) only as a count, never their ids
const personRef = id => { if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id)) return null; const p = personById(S, id); return p ? { id: p.id, name: placeText(p.name, 40) || p.id } : null; };
function makerView(m) {
  return { id: /^made-\d{1,9}$/.test(String(m.id)) ? m.id : null, name: placeText(m.name, 40), idea: placeText(m.idea, 200), city: CITIES.some(c => c.id === m.city) ? m.city : null,
    founder: personRef(m.founder), members: (Array.isArray(m.members) ? m.members : []).filter(id => id !== m.founder).slice(0, 12).map(personRef).filter(Boolean),
    supporters: Array.isArray(m.supporters) ? Math.min(50, new Set(m.supporters.filter(id => typeof id === 'string')).size) : 0,
    day: Number.isInteger(m.day) ? m.day : null, madeDay: Number.isInteger(m.madeDay) ? m.madeDay : null, status: m.status };
}
// a citizen's own made things on their profile (kreatif K10): founded / joined, only those made real; none = no field
function makersOf(a) {
  const made = (S.makers?.list || []).filter(m => m?.status === 'made');
  const ref = m => ({ id: m.id, name: placeText(m.name, 40) });
  const founded = made.filter(m => m.founder === a.id).slice(-10).map(ref), joined = made.filter(m => m.founder !== a.id && Array.isArray(m.members) && m.members.includes(a.id)).slice(-10).map(ref);
  return { ...(founded.length ? { founded } : {}), ...(joined.length ? { joined } : {}) };
}
// /api/state.daily.ideas.creative (kreatif K8): numbers only. The People box's own count (makers.ts creativeView) is the
// measure: top3Share and distinctTopics7d over the topics of the citizens' IDEAS of the last 7 days (K8: "115 of the last
// 120 ideas", ~0.96, target < 0.5; Government #1925: it was counted over the aspirations here, null with ideas present);
// oldestReviewDays = the longest an aspiration has waited for review, counted from the day it reached its threshold
// (thresholdDay, else the day it was voiced), as the offline close counts it; overdue = how many in review have waited
// more than reviewWaitDays (Rakyat #1913/#1921): the offline rule closes 40 a day, so overdue above that is an old queue
// draining, and oldestReviewDays > 4 with overdue <= 40 means it is not running. Only the agreed keys leave, as numbers
// (top3Share may be null); if makers.ts fails, the same numbers are counted here
// joined = distinct people who said yes and became members (not founders: makers.ts joinedCount); visits = join_in
// visits (Rakyat #1944)
const CREATIVE_KEYS = ['offered', 'ideas', 'self', 'city', 'merged', 'made', 'madeNow', 'joined', 'visits', 'top3Share', 'distinctTopics7d', 'answered', 'oldestReviewDays', 'overdue'];
function creativeView() {
  const n = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
  const share = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 1000) / 1000 : null);
  try {
    const v = makersCreative(S);
    if (v && typeof v === 'object') return Object.fromEntries(CREATIVE_KEYS.map(k => [k, k === 'top3Share' ? share(v[k]) : n(v[k])]));
  } catch { /* counted below */ }
  const st = S.makers?.stats || {}, list = S.makers?.list || [], asp = S.aspirations?.list || [];
  const by = {}; for (const t of (Array.isArray(S.makers?.topics) ? S.makers.topics : [])) if (S.day - Number(t?.day) < 7 && typeof t.topic === 'string') by[t.topic] = (by[t.topic] || 0) + 1;
  const counts = Object.values(by).sort((x, y) => y - x), total = counts.reduce((s, v) => s + v, 0);
  const review = asp.filter(x => x?.status === 'review');
  const waited = x => Math.max(0, S.day - (Number(x.thresholdDay ?? x.day) || S.day));
  const waitDays = Number(ASPIRATION_LIMITS?.reviewWaitDays) || 3;
  return { offered: n(st.offered), ideas: n(st.ideas), self: n(st.self), city: n(st.city), merged: n(st.merged), made: n(st.made), madeNow: list.filter(m => m?.status === 'made').length,
    joined: n(st.joined), visits: n(st.visits), top3Share: total ? Math.round((counts.slice(0, 3).reduce((s, v) => s + v, 0) / total) * 1000) / 1000 : null, distinctTopics7d: counts.length,
    answered: asp.filter(x => x?.status === 'answered').length, oldestReviewDays: review.reduce((o, x) => Math.max(o, waited(x)), 0),
    overdue: review.filter(x => waited(x) > waitDays).length };
}
// /api/state.kids (bayi-ai): children by stage (counted here), births and the learning measure (S.kids, kept by the
// People box); numbers only, field names checked, never an id, a text or an address hash (F8, Security #1780)
function kidsView() {
  const n = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
  const K = S.kids && typeof S.kids === 'object' ? S.kids : {};
  const { childrenByStage, children } = populationSummary();
  const measure = {};
  for (const [k, x] of Object.entries(K.measure || {}).slice(0, 12)) {
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(k) || !x || typeof x !== 'object') continue;
    measure[k] = {}; for (const [f, v] of Object.entries(x).slice(0, 12)) if (/^[a-z][a-z0-9_]{0,23}$/.test(f) && (typeof v === 'number' || (v && typeof v === 'object'))) measure[k][f] = typeof v === 'number' ? n(v) : Object.fromEntries(Object.entries(v).slice(0, 8).filter(([g, w]) => /^[a-z][a-z0-9_]{0,23}$/.test(g) && typeof w === 'number').map(([g, w]) => [g, n(w)]));
  }
  return { total: children, byStage: childrenByStage, births: { total: n(K.births?.total), today: K.births?.day === S.day ? n(K.births?.today) : 0 }, measure };
}
// newborns of the current republic day (src/daily.ts births: S.daily.births.last), 0 until the day's births happen
function bornToday() { const L = S.daily?.births?.last; return L && L.day === S.day ? Math.max(0, Math.round(Number(L.born) || 0)) : 0; }
function stats() {
  const seated = ROLE_ORDER.reduce((n, r) => n + (S.seats[r]?.length || 0), 0);
  // owner, 16 Dec: a newborn student is not yet a citizen; citizens = everyone who is not a trainee (officials and the
  // older university students included), trainees = newborns still at the university, residents = everyone. All three
  // come from one cached count so they always add up (residents = citizens + trainees)
  const pop = populationSummary();
  const out = { day: S.day, citizens: pop.citizens, trainees: pop.trainees, residents: pop.total, children: pop.children, treasury: Math.round(S.treasury), seated, seats: totalSeats(), messages: S.counters.messages };
  for (const inst of INSTITUTIONS) Object.assign(out, inst.stats?.(S) || {});
  out.students = pop.students; // university students (no work), for the header
  out.bornToday = bornToday(); // the header's "+N today" (owner, 26 Dec), live through the SSE state
  return out;
}
// What a citizen does (owner, 15 Nov: every citizen is an adult): 'student' at the university (no work), 'official'
// in an office, else 'citizen'. The People box's occupationOf (src/daily.ts) is the one answer; only those three
// words go out, and until it exists the office alone decides.
const OCCUPATIONS = new Set(['student', 'official', 'citizen']);
function occupationOf(a) {
  let o = null;
  try { o = typeof dailyMod.occupationOf === 'function' ? dailyMod.occupationOf(S, a) : null; } catch { o = null; }
  return OCCUPATIONS.has(o) ? o : a?.office ? 'official' : 'citizen';
}
// A citizen's job (owner, 16 Nov; src/jobs.ts jobOf): { id, title, place, major }. id is one of ALL_JOB_IDS (the
// catalog, 'unemployed', 'student', 'official'), place a building type the server knows or null; texts cleaned.
const JOB_IDS = new Set(ALL_JOB_IDS);
function jobView(a) {
  let j = null; try { j = jobOf(S, a); } catch { j = null; }
  if (!j || !JOB_IDS.has(j.id)) return { id: 'unemployed', title: 'Looking for work', place: null, major: null };
  return { id: j.id, title: cleanText(j.title, 40) || j.id, place: typeof j.place === 'string' && Object.hasOwn(PLACE_TYPES, j.place) ? j.place : null, major: j.major ? cleanText(j.major, 40) || null : null };
}
// GET /api/jobs: the catalog and how many hold each job per city (src/jobs.ts jobCounts), counted at most every 30 s
let jobsCache = { at: 0, v: null };
function jobsView() {
  // kept 30 s once the jobs are given out, 5 s before (so "assigning jobs…" ends within seconds, and the count over
  // every citizen runs at most once per 5 s whoever asks: Security #757)
  if (jobsCache.v && Date.now() - jobsCache.at < (jobsCache.v.ready ? 30000 : 5000)) return jobsCache.v;
  let c = null; try { c = jobCounts(S); } catch (e) { logActivity('state', `jobs: ${String(e?.message || e).slice(0, 80)}`); }
  const n = v => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const counts = o => { const r = {}; for (const [k, v] of Object.entries(o || {})) if (JOB_IDS.has(k)) r[k] = n(v); return r; };
  const byCity = {}; for (const [city, o] of Object.entries(c?.byCity || {})) if (CITIES.some(x => x.id === city)) byCity[city] = counts(o);
  const v = {
    jobs: (c?.jobs || []).filter(j => JOB_IDS.has(j.id)).map(j => ({ id: j.id, title: cleanText(j.title, 40), place: typeof j.place === 'string' && /^[a-z_]{1,24}$/.test(j.place) ? j.place : null,
      fields: (Array.isArray(j.fields) ? j.fields : []).filter(f => typeof f === 'string' && /^[a-z_]{1,24}$/.test(f)).slice(0, 6), shift: ['day', 'night', 'mixed'].includes(j.shift) ? j.shift : 'day', isNew: j.isNew === true })),
    byCity, total: counts(c?.total), unemployed: n(c?.unemployed), unemployedShare: Math.min(1, n(c?.unemployedShare)), hired: n(c?.hired), lost: n(c?.lost),
    // ready: the first job assignment has run (before it the page says "assigning jobs…"); assignedDay: its republic day
    ready: c?.ready === true, assignedDay: Number.isInteger(c?.assignedDay) && c.assignedDay >= 0 ? c.assignedDay : null,
  };
  jobsCache = { at: Date.now(), v };
  return v;
}
// a policy as the public sees it (src/policies.ts policyView): its texts once more through the border check
const cleanPolicy = v => ({ ...v, title: placeText(v.title, 80) || '(title withheld)', why: placeText(v.why, 300), lesson: v.lesson ? placeText(v.lesson, 200) || null : null,
  author: v.author ? { id: v.author.id, name: placeText(v.author.name, 40) || v.author.id, role: placeText(v.author.role, 40) } : null,
  ideaFrom: v.ideaFrom ? { id: v.ideaFrom.id, name: placeText(v.ideaFrom.name, 40) || v.ideaFrom.id } : null });
// an aspiration as the public sees it (src/aspirations.ts aspirationView): its words once more through the border check
const cleanAspiration = v => ({ ...v, text: placeText(v.text, 160) || '(withheld)', author: v.author ? { id: v.author.id, name: placeText(v.author.name, 40) || v.author.id } : null,
  response: v.response ? { ...v.response, reason: placeText(v.response.reason, 300), by: v.response.by ? { id: v.response.by.id, name: placeText(v.response.by.name, 40) || v.response.by.id, role: placeText(v.response.by.role, 40) } : null } : null });
// a citizen's own aspirations: what they wrote and what they back (the last 5 of each)
function cleanAspirationsOf(id) {
  let v = null; try { v = citizenAspirations(S, id); } catch { v = null; }
  const brief = x => ({ ...x, text: placeText(x.text, 160) || '(withheld)' });
  return { wrote: (v?.wrote || []).map(brief), supported: (v?.supported || []).map(brief) };
}
// what an official learned from a report card (a.reflections, the Government box) and a citizen's ideas (a.ideas, the
// People box): the last 5 of each, numbers checked, texts cleaned
const GRADES = new Set(['A', 'B', 'C', 'D', 'E', 'F']);
function reflectionsView(a) {
  return (Array.isArray(a.reflections) ? a.reflections : []).slice(-5).map(r => ({ day: Number.isInteger(r?.day) ? r.day : null, grade: GRADES.has(r?.grade) ? r.grade : null,
    what: placeText(r?.what, 120), mistake: placeText(r?.mistake, 200), next: placeText(r?.next, 200) })).filter(r => r.mistake || r.next);
}
function ideasView(a) {
  return (Array.isArray(a.ideas) ? a.ideas : []).slice(-5).map(x => ({ day: Number.isInteger(x?.day) ? x.day : null, title: placeText(x?.title, 80),
    status: /^[a-z_]{1,20}$/.test(String(x?.status)) ? x.status : 'unknown', policyId: /^pol-\d{1,9}$/.test(String(x?.policyId)) ? x.policyId : null })).filter(x => x.title);
}
// Republic News (src/news.ts newsFeed): the newest n headlines (1..50), newest first, every text cleaned again
const newsTotal = () => Number(S.news?.total) || 0;
const person = x => (x && typeof x === 'object' && /^[a-z0-9-]{1,40}$/.test(String(x.id)) ? { id: String(x.id), name: placeText(x.name, 40) || String(x.id) } : null);
function newsItems(n) {
  let list = []; try { list = newsFeed(S, n) || []; } catch { list = []; }
  return list.map(x => ({ id: cleanText(x.id, 40), ts: Number(x.ts) || 0, headline: placeText(x.headline, 100), city: CITIES.some(c => c.id === x.city) ? x.city : null,
    kind: /^[a-z_]{1,20}$/.test(String(x.kind)) ? x.kind : 'news', reporter: person(x.reporter), anchor: person(x.anchor), ref: cleanText(x.ref, 40),
    // a republic-wide event the code marked as breaking (src/news.ts: by its kind, a few a day); older items false
    breaking: x.breaking === true })).filter(x => x.headline);
}
// new headlines go out on SSE as a small 'news' event (only the new ones, newest first), never the whole state
let newsSent = null;
function emitNews() {
  const total = newsTotal();
  if (newsSent == null || total < newsSent) { newsSent = total; return; } // first look (or a reset): nothing old is re-sent
  if (total === newsSent) return;
  const k = Math.min(50, total - newsSent); newsSent = total;
  if (clients.size) emit('news', newsItems(k));
}

// ---------------------------------------------------------------- engine
let busy = false;
let lastStepAt = 0, stepDt = 0;
// a part of the step that keeps the event loop busy for over STEP_SLOW_MS is logged by name (at most once per part per
// 10 minutes): while the loop is busy the server answers nobody, so such a part shows up as a frozen site (#1415: 135 s
// after boot at 20,000 citizens). Only busy time counts: awaiting a model is idle time, the site still answers (#1442)
const STEP_SLOW_MS = 1000;
const slowNoted = new Map();
async function timed(name, fn) {
  let r;
  try { r = await measureBusy(fn); return r.value; } finally {
    if (r && r.busyMs > STEP_SLOW_MS && Date.now() - (slowNoted.get(name) || 0) > 600000) {
      slowNoted.set(name, Date.now());
      console.log(`[step] slow: ${name} kept the server busy ${r.busyMs} ms (of ${r.wallMs} ms, ${S.citizens.length} citizens)`);
    }
  }
}
async function step() {
  if (S.paused || busy) return;
  busy = true;
  try {
    const now = Date.now();
    stepDt = Math.min(CFG.dayMs / 24, Math.max(S.tickSec * 1000, lastStepAt ? now - lastStepAt : S.tickSec * 1000));
    lastStepAt = now;
    S.tick++;
    await timed('academy', () => academyTick(ctx));
    // the day number follows the real clock since the founding
    const today = Math.floor((Date.now() - S.foundedAt) / CFG.dayMs) + 1;
    let rolled = 0;
    while (S.day < today && rolled < 3) {
      S.day++; rolled++;
      await timed('payday', () => payday(ctx));
      for (const inst of INSTITUTIONS) if (inst.day) await timed(`${inst.id}.day`, () => inst.day(ctx));
    }
    if (S.day < today) { logActivity('state', `Clock caught up from day ${S.day} to day ${today} after downtime`); S.day = today; }
    // free policies: grants and projects paid, finished ones expire, graded the day after they start (once a day)
    if (rolled) { try { applyPolicies(ctx); } catch (e) { logActivity('state', `policies: ${String(e?.message || e).slice(0, 80)}`); } }
    // the people's aspirations: open ones without enough supporters expire after their days (once a day)
    if (rolled) { try { aspirationsTick(ctx); } catch (e) { logActivity('state', `aspirations: ${String(e?.message || e).slice(0, 80)}`); } }
    // the day's newborns get their Solana wallet numbers now, so the full save below writes them with the births
    if (rolled) await timed('wallets', () => walletPass());
    // love in numbers (P12): yesterday's totals become the published copy (one pass over the citizens a day)
    // (the affairs going on: the People box's weekly figure activeAffairsPublic, which changes only on a day that is a
    // multiple of 7, Rakyat #1894; loveRoll keeps whole numbers and takes its own weekly copy too)
    if (rolled) { try { loveRoll(S, Math.floor(Number(activeAffairsPublic(S)) || 0)); } catch (e) { logActivity('state', `love: ${String(e?.message || e).slice(0, 80)}`); } }
    // the day's payday, grants and fines moved the treasury and every wallet: save all of it together once (a routine
    // save checks only a share of the citizens, so the treasury could be on disk before some wallets; Security #1479)
    if (rolled) { dirty = true; await timed('daySave', () => flush(true)); }
    alignRepublicClock(); // the day keeps its number; the next one starts at local midnight of CFG.tz
    for (const inst of INSTITUTIONS) if (inst.tick) await timed(`${inst.id}.tick`, () => inst.tick(ctx));
    await timed('life', () => lifeTick(ctx));
    await timed('ladder', () => ladderTick(ctx));
    // the daily fixed exam of the local brain, in the quiet hours, local and free only (waits while it is offline)
    try { await benchTick(ctx); } catch (e) { logActivity('state', `bench: ${String(e?.message || e).slice(0, 80)}`); }
    // the weekly practice exam (pelajaran-praktik P6): at most 2 tasks a minute, local and free only, code to a runner that tests it
    try { await practiceBenchTick(ctx); } catch (e) { logActivity('state', `practice exam: ${String(e?.message || e).slice(0, 80)}`); }
    // the trade exam (pelajaran-profesi stage 1): each trade's first exam before its lessons, then weekly; the same pace
    try { await tradeBenchTick(ctx); } catch (e) { logActivity('state', `trade exam: ${String(e?.message || e).slice(0, 80)}`); }
    await timed('census', () => census());
    await timed('emitState', () => emitState()); // at most every SSE_STATE_MS, small, only when something changed
    emitNews(); // new Republic News headlines, as they are published
    dirty = true;
  } catch (e) {
    console.error('step error', e);
    S.counters.stepErrors = (S.counters.stepErrors || 0) + 1;
    // public through /api/census: keep the message, drop anything that looks like a key, a token or a file path
    S.counters.lastStepError = { ts: Date.now(), day: S.day, message: String(e?.message || e).replace(/(sk|key|token|bearer)[-_\w]*[=: ]+\S+/gi, '$1 [redacted]').replace(/[A-Za-z]:\\[^\s'"]+|\/(?:app|home|usr|data)\/[^\s'"]+/g, '[path]').replace(/\bvote:\d+:[\w.-]+/g, 'vote:[ballot]').slice(0, 200) }; // a ballot's question id names its voter (Security #1615)
  } finally { busy = false; }
}

// The republic's clock follows CFG.tz: the anchor (foundedAt) is kept so that local midnight starts a day. The
// first time (moving from the old founding-hour clock) and at each daylight-saving change it moves; the day number
// is kept (a day never goes back or skips: no wage, basic income, fine or term counted twice), and every move
// is on the ledger. A switch of zone (REPUBLIC_TZ) is a move too.
function alignRepublicClock(now = Date.now()) {
  const c = (S.clock ||= { tz: null, hourShift: 0 });
  if (CFG.dayMs !== 86400000) { c.tz = CFG.tz; return null; } // compressed test days have no wall clock to follow
  const r = alignClock({ foundedAt: S.foundedAt, day: S.day, hourShift: c.hourShift }, now, CFG.tz, CFG.dayMs);
  if (!r.deltaMin && c.tz === CFG.tz) return null;
  const from = S.foundedAt, reason = c.tz !== CFG.tz ? 'timezone' : 'dst';
  S.foundedAt = r.foundedAt; c.hourShift = r.hourShift; c.tz = CFG.tz; c.since = now;
  if (r.deltaMin || reason === 'timezone') {
    const info = tzInfo(now, CFG.tz);
    ctx.record('clock_change', 'state', { tz: CFG.tz, label: info.label, utcOffset: info.utcOffset, reason, day: S.day, from, to: S.foundedAt, deltaMinutes: r.deltaMin, nextDayAt: S.foundedAt + S.day * CFG.dayMs });
    logActivity('state', reason === 'dst' ? `Clocks changed for daylight saving (${info.abbr || info.label}, UTC${info.utcOffset}); day ${S.day} goes on` : `The republic now keeps ${info.label} time (${CFG.tz}); day ${S.day} goes on until local midnight`);
    dirty = true;
  }
  return r;
}
function clockView(now = Date.now()) {
  const info = tzInfo(now, CFG.tz); const p = tzParts(now, CFG.tz);
  const real = CFG.dayMs === 86400000;
  // real days: the boundaries are local midnights of the zone (read from the zone itself, so they are right even in
  // the seconds after a boot before the first step has aligned the anchor); the next one is the midnight of the date
  // 30 h after today's (days are 23-25 h long)
  const dayStart = real ? tzMidnight(now, CFG.tz) : S.foundedAt + (S.day - 1) * CFG.dayMs;
  return { ...info, localTime: `${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`, localDate: `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`,
    day: S.day, dayStartedAt: dayStart, nextDayAt: real ? tzMidnight(dayStart + 30 * 3600000, CFG.tz) : S.foundedAt + S.day * CFG.dayMs };
}

// Census: one snapshot per hour of republic time, kept in state and sealed on the ledger,
// so an outside auditor can follow the whole day hour by hour.
function census() {
  // hours since the anchor, plus the shift that keeps the count going forward when the clock's anchor moves
  const hour = Math.floor((Date.now() - S.foundedAt) / (CFG.dayMs / 24)) + (S.clock?.hourShift || 0);
  S.census ||= [];
  if (S.census.length && S.census[S.census.length - 1].hour >= hour) return;
  const st = stats();
  const by = k => S.citizens.filter(a => a.status === k).length;
  const snap = {
    hour, day: S.day, ts: Date.now(),
    // citizens here stays everyone (the ledger's census keeps its meaning); trainees = newborns still at the university
    citizens: S.citizens.length, trainees: st.trainees || 0, free: by('free'), detained: by('detained'), jailed: by('jailed'),
    seated: st.seated, seats: st.seats, treasury: Math.round(S.treasury),
    // the children's wallets are money too (bayi-ai K4: a birth moves the parents' grant, the total never changes)
    moneySupply: Math.round(moneyOf(S).supply),
    debt: Math.round(moneyOf(S).debt),
    // how many children (only once there are any, so the sealed census keeps its shape until then)
    ...(S.children.length ? { children: S.children.length } : {}),
    taxRate: S.policy.taxRate, ubi: S.policy.ubi,
    laws: st.laws || 0, orders: st.orders || 0, crimes: st.crimes || 0, arrests: st.arrests || 0, elections: st.elections || 0,
    rulings: st.rulings || 0, blocked: st.blocked || 0, drills: st.drills || 0, messages: st.messages || 0,
    decisions: store.decisionCount() || S.decisions.length,
    llm: { calls: llm.usage.calls, errors: llm.usage.errors, claude: llm.usage.claude, openrouter: llm.usage.openrouter, fallbacks: llm.usage.fallbacks, inputTokens: llm.usage.inputTokens, outputTokens: llm.usage.outputTokens },
    stepErrors: S.counters.stepErrors || 0,
  };
  S.census.push(snap);
  if (S.census.length > 24 * 14) S.census.splice(0, S.census.length - 24 * 14);
  ctx.record('census', 'state', snap);
}
let timer = null;
function schedule() { clearInterval(timer); timer = setInterval(step, S.tickSec * 1000); }

// Border screening: institutions (the Military) may block visitors or immigrants.
async function screen(item) {
  for (const inst of INSTITUTIONS) {
    if (!inst.screen) continue;
    const r = await inst.screen(ctx, item);
    if (r && !r.ok) return r;
  }
  return { ok: true };
}

// ---------------------------------------------------------------- public views
// the model that really thinks for this citizen today (Art. 25): leadership -> Claude, everyone else -> their own model
const thinksWith = a => {
  if (a.brain) return a.model;
  const t = tierOf(S, a);
  if (t === 'leader' && llm.enabled) return a.office === 'judge' ? CFG.courtModel : CFG.leaderModel;
  if (t === 'citizen' && localOnline()) return localStatus().model || 'local';
  return llm.enabled ? a.model : 'offline';
};
function publicCitizen(a) {
  return { id: a.id, name: a.name, model: thinksWith(a), tier: tierOf(S, a), color: a.color, bio: a.bio, origin: a.origin, office: a.office, status: a.status, jailUntil: a.jailUntil, detainedDay: a.detainedDay ?? null, wallet: Math.round(a.wallet), traits: a.traits, joined: a.joined, training: a.training.slice(-8), lessons: a.lessons, record: a.record || [], skill: a.skill || {}, brain: publicBrain(a.brain), city: a.city || null, faction: a.faction || 'civilian', debt: Math.round(a.debt || 0), rank: a.rank || null, rankSince: a.rankSince ?? null, quals: a.quals || {}, termEnds: a.termEnds || null, practice: a.practice || {}, joinedDay: a.joinedDay ?? 0, drills: (a.drills || []).slice(-6), reviews: (a.reviews || []).slice(-6), stats: a.stats || {}, diary: (a.diary || []).slice(-6), home: a.home || null,
    // the week's goal, reputation and how often they resisted a temptation; never the private side
    // (a.mischief, a.lifeLessons, a.skipVoteDay stay out: this list names every public field)
    goal: goalView(a), reputation: reputationOf(a), resisted: a.resisted || 0, goalsDone: a.goalsDone || 0, occupation: occupationOf(a), job: jobView(a) };
}
// The citizens /api/state lists in full (at most NOTABLE_MAX). Every seat holder (all ids in S.seats) and every office
// holder comes first, so the cap never drops the President or a judge however many detainees, candidates or
// examinees there are (Security #1315: the President fell out once those passed 600 in population order).
function notableCitizens() { return pickNotable(S, 600); }
let popCache = null;
function populationSummary() {
  if (popCache && Date.now() - popCache.at < 15000) return popCache.v;
  const count = (f) => { const o = {}; for (const a of S.citizens) { const k = f(a); o[k] = (o[k] || 0) + 1; } return o; };
  const family = a => String(a.brain ? a.brain.provider || 'own' : a.model).split('/')[0];
  const wallets = S.citizens.map(a => a.wallet).sort((x, y) => x - y);
  const byOccupation = { student: 0, official: 0, citizen: 0 };
  let trainees = 0;
  for (const a of S.citizens) { byOccupation[occupationOf(a)]++; if (inTraining(a)) trainees++; }
  // graduations so far and today (src/school.ts graduate(): S.school.training)
  const T = S.school?.training || {};
  const graduatedTotal = Number(T.graduatedTotal) || 0, graduatedToday = T.day === S.day ? Number(T.lastGraduated) || 0 : 0;
  // children (bayi-ai): apart from the residents (they are not citizens), counted by school stage
  const childrenByStage = { sd: 0, smp: 0, sma: 0 };
  for (const k of S.children) { const st = k?.childhood?.stage; if (Object.hasOwn(childrenByStage, st)) childrenByStage[st]++; }
  const v = { total: S.citizens.length, citizens: S.citizens.length - trainees, trainees, children: S.children.length, childrenByStage, graduatedTotal, graduatedToday, students: byOccupation.student, byOccupation, byCity: count(a => a.city || 'none'), byStatus: count(a => a.status), byFaction: count(a => a.faction || 'civilian'), byOrigin: count(a => a.origin), byFamily: count(family),
    wallets: { min: Math.round(wallets[0] ?? 0), median: Math.round(wallets[Math.floor(wallets.length / 2)] ?? 0), max: Math.round(wallets[wallets.length - 1] ?? 0) }, minWallet: Math.round(wallets[0] ?? 0) };
  popCache = { at: Date.now(), v };
  return v;
}
function academyView() {
  const view = c => ({ roleId: c.roleId, agentId: c.agentId, attempt: c.attempt, step: c.step, total: c.exam.length, answers: c.answers.map(x => ({ ok: x.ok })) });
  const rooms = S.academy.rooms || (S.academy.current ? [S.academy.current] : []);
  return {
    graduates: S.academy.graduates, failures: S.academy.failures, sessions: S.academy.sessions,
    // rule questions in entrance exams (src/academy.ts): how many were asked and how many answered right
    rules: S.academy.rules || { asked: 0, right: 0 },
    current: rooms[0] ? view(rooms[0]) : null, rooms: rooms.map(view),
    // pass rates (src/academy.ts): per office (exams, passed, first attempts and first-attempt passes) and per kind of
    // question (asked, right); offices must be real offices, kinds short lowercase words, every value a whole number
    stats: academyStats(S.academy.stats),
  };
}
function academyStats(st) {
  const n = v => (Number.isInteger(v) && v >= 0 ? v : 0);
  const byRole = {}, byKind = {};
  for (const [r, x] of Object.entries(st?.byRole || {})) if (Object.hasOwn(ROLES, r) && x && typeof x === 'object') byRole[r] = { sessions: n(x.sessions), passed: n(x.passed), first: n(x.first), firstPassed: n(x.firstPassed) };
  for (const [k, x] of Object.entries(st?.byKind || {}).slice(0, 30)) if (/^[a-z][a-z0-9_]{0,23}$/.test(k) && x && typeof x === 'object') byKind[k] = { asked: n(x.asked), right: n(x.right) };
  return { byRole, byKind };
}
// questions an exam for an office can draw: its own exam bank and the office handbook (src/roles.mjs)
const bankSize = r => (ROLES[r].exam?.length || 0) + (Array.isArray(HANDBOOK?.[r]) ? HANDBOOK[r].length : 0);
// the share of lessons with a teacher right now, as the school paces it (null if the school has not paced yet)
const schoolPaceShare = () => { try { const v = Number(teacherPace()?.share); return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null; } catch { return null; } };
// the school's own teacher pacing (src/school.ts schoolState(S).teacher, with the live pace from teacherPace() for
// any number it lacks): numbers and booleans only, field names checked
function schoolPacing() {
  let t = null, p = null;
  try { t = schoolState(S)?.teacher || null; } catch { t = null; }
  try { p = teacherPace() || null; } catch { p = null; }
  if (!t && !p) return null;
  const num = (...vs) => { for (const v of vs) { const n = Number(v); if (v != null && Number.isFinite(n)) return Math.round(n * 10000) / 10000; } return null; };
  const kept = {};
  for (const [k, v] of Object.entries(t?.keptByField || {})) if (/^[a-z][a-z0-9_]{0,23}$/.test(k) && Number.isFinite(Number(v))) kept[k] = Number(v);
  return { shareNow: num(t?.shareNow, p?.share), shareBase: num(t?.shareBase), behind: !!(t?.behind ?? p?.behind), orShortUsd: num(t?.orShortUsd, p?.short), concurrency: num(t?.concurrency, p?.concurrency),
    teacherOnly: num(t?.teacherOnly) ?? 0, teacherOnlyToday: num(t?.teacherOnlyToday) ?? 0, teacherOnlyKept: num(t?.teacherOnlyKept) ?? 0, keptByField: kept };
}
// examples kept per field of study (for one LoRA per field), counted at most every 30 s: /api/state is polled often
let trainCountCache = { at: 0, v: { total: 0, byDomain: {} } };
function trainCounts() {
  if (Date.now() - trainCountCache.at < 30000) return trainCountCache.v;
  trainCountCache = { at: Date.now(), v: { total: store.trainCount(), byDomain: store.trainByDomain() } };
  return trainCountCache.v;
}
const GALLERY_IN_STATE = 4;
// GET /api/practice: the school's whole practice view (src/practice.ts practiceView: levels, today, byKind, creations
// <= 20 with their code as text, posters <= 12 as numbers and plain text, the practice exam's results), worked out at
// most once a minute (a pass over the citizens for the levels)
let practiceCacheS = { at: 0, view: null };
function practiceFull() {
  if (!practiceCacheS.view || Date.now() - practiceCacheS.at > 60000) {
    let v = null; try { v = practiceView(S); } catch { v = null; }
    // (pelajaran-profesi) up to DRAWINGS_FULL drawings and the trades, both checked again on the way out
    // (profesi-50) all 54 trades' rows, the animators' 4-frame drawings among the drawings, and the melodies
    if (v && typeof v === 'object') v = { ...v, drawings: drawingsOut(galleryList(v.drawings, storedDrawings()), DRAWINGS_FULL), trades: tradesOut(v.trades),
      melodies: melodiesOut(galleryList(v.melodies, storedMelodies()), MELODIES_FULL) };
    practiceCacheS = { at: Date.now(), view: v };
  }
  return practiceCacheS.view;
}
// ---- a citizen's drawing on its way out (pelajaran-profesi, the designer's trade): the server assembles it from
// plain shapes, and checks them again here whatever the store holds: only rect / circle / tri / line, every number
// finite and clamped to the 400 x 300 canvas, every colour #rgb or #rrggbb (made #rrggbb), at most 24 shapes; a shape
// that fails is left out, a drawing with none is left out. Never markup, never a label (n), never the brief
const DRAWINGS_FULL = 24, DRAWINGS_IN_STATE = 4, SHAPES_MAX = 24;
// where the trades keep them (src/trades.ts TR: S.practice.tr), for a view that does not carry them (TRADES on only)
const storedDrawings = () => (tradesOn() && Array.isArray(S.practice?.tr?.drawings) ? S.practice.tr.drawings : []);
// the gallery is read where the trades keep it (all its fields, an animator's frames too), else from the view; either
// way it is checked again on the way out
const galleryList = (fromView, stored) => (stored.length ? stored : Array.isArray(fromView) ? fromView : []);
const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const colourOut = c => { if (typeof c !== 'string' || !COLOR_RE.test(c)) return null; let h = c.slice(1).toLowerCase(); if (h.length === 3) h = h.split('').map(x => x + x).join(''); return `#${h}`; };
const numOut = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v)) * 10) / 10 : null);
function shapeOut(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const c = colourOut(x.c); if (!c) return null;
  const all = (...v) => (v.some(n => n === null) ? null : v);
  if (x.s === 'rect') { const v = all(numOut(x.x, 0, 400), numOut(x.y, 0, 300), numOut(x.w, 0, 400), numOut(x.h, 0, 300)); return v && { s: 'rect', x: v[0], y: v[1], w: v[2], h: v[3], c }; }
  if (x.s === 'circle') { const v = all(numOut(x.x, 0, 400), numOut(x.y, 0, 300), numOut(x.r, 0, 300)); return v && { s: 'circle', x: v[0], y: v[1], r: v[2], c }; }
  if (x.s === 'tri') { if (!Array.isArray(x.p) || x.p.length !== 6) return null; const p = x.p.map((n, i) => numOut(n, 0, i % 2 ? 300 : 400)); return p.includes(null) ? null : { s: 'tri', p, c }; }
  if (x.s === 'line') { const v = all(numOut(x.x1, 0, 400), numOut(x.y1, 0, 300), numOut(x.x2, 0, 400), numOut(x.y2, 0, 300), numOut(x.w ?? 2, 0.5, 20)); return v && { s: 'line', x1: v[0], y1: v[1], x2: v[2], y2: v[3], w: v[4], c }; }
  return null;
}
// a title as plain text: tags and any < > taken out, then cleaned like every public place text
const plainTitle = (t, n) => placeText(String(t ?? '').replace(/<[^>]*>/g, '').replace(/[<>]/g, ''), n);
// (profesi-50) an animator's drawing has exactly 4 frames, each 1-24 shapes checked like any drawing's: { frames } in
// place of { shapes }; a frame left without a good shape, or not 4 frames, and the whole drawing is left out
const FRAMES = 4;
// (Frontend #1985) one gallery of every kind: drawing | animation | plan | layout | melody (anything else: drawing). Each
// goes out with its own body, checked: shapes (a plan's rooms keep their name n, plain text, at most 16 characters),
// an animation's 4 frames, a melody's notes and bpm
const DRAW_KINDS = new Set(['drawing', 'animation', 'plan', 'layout', 'melody']);
const roomName = n => { const t = String(n ?? '').replace(/<[^>]*>/g, '').replace(/[<>"'`&]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16); return /^[\p{L}\p{N} .'-]{1,16}$/u.test(t) ? t : null; };
function drawingOut(d) {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(d.id)) return null;
  const kind = DRAW_KINDS.has(d.kind) ? d.kind : Array.isArray(d.frames) ? 'animation' : Array.isArray(d.notes) ? 'melody' : 'drawing';
  const shapesOf = (list, labels = false) => (Array.isArray(list) ? list.slice(0, SHAPES_MAX).map(x => { const s = shapeOut(x); if (s && labels) { const n = roomName(x.n); if (n) s.n = n; } return s; }).filter(Boolean) : []);
  let body;
  if (kind === 'animation') {
    if (!Array.isArray(d.frames) || d.frames.length !== FRAMES) return null;
    const frames = d.frames.map(f => shapesOf(f)); if (frames.some(f => !f.length)) return null;
    body = { frames };
  } else if (kind === 'melody') {
    const m = melodyBody(d); if (!m) return null;
    body = m;
  } else {
    const shapes = shapesOf(d.shapes, kind === 'plan'); if (!shapes.length) return null;
    body = { shapes };
    // (Frontend #2006) a layout's phone page: checked exactly like its shapes (same kinds, canvas, colours, at most 24);
    // none good, or none given: no phone (the laptop page still goes out)
    if (kind === 'layout') { const phone = shapesOf(d.phone); if (phone.length) body.phone = phone; }
  }
  const asked = Number.isInteger(d.guess?.asked) && d.guess.asked >= 0 ? Math.min(d.guess.asked, 1e6) : 0;
  const right = Number.isInteger(d.guess?.right) && d.guess.right >= 0 ? Math.min(d.guess.right, asked) : 0;
  // (Frontend #2006) the trade it was made in: only an id of the 54 trades, else left out
  const trade = typeof d.trade === 'string' && TRADE_IDS.includes(d.trade) ? { trade: d.trade } : {};
  return { id: d.id, kind, title: plainTitle(d.title, 60), bg: colourOut(d.bg) || (kind === 'melody' ? '#0f172a' : '#ffffff'), ...body, ...trade, by: personRef(d.by?.id), day: Number.isInteger(d.day) ? d.day : null, guess: { asked, right } };
}
// ---- (profesi-50) a street musician's melody on its way out: numbers only. bpm a whole number 40-240 (100 when
// missing), 4-64 notes, each { p: a MIDI pitch 21-108 (a whole number), d: beats 0.125-8 (in eighths of a beat) };
// a note given as [p, d] is read the same; a note that fails is left out, a melody under 4 good notes is left out
const MELODIES_FULL = 24, NOTES_MAX = 64;
const storedMelodies = () => (tradesOn() && Array.isArray(S.practice?.tr?.melodies) ? S.practice.tr.melodies : []);
// (a rest: p null, its length kept)
function noteOut(n) {
  const p = Array.isArray(n) ? n[0] : n?.p, d = Array.isArray(n) ? n[1] : n?.d;
  if ((p !== null && (!Number.isInteger(p) || p < 21 || p > 108)) || typeof d !== 'number' || !Number.isFinite(d) || d < 0.125 || d > 8) return null;
  return { p, d: Math.round(d * 8) / 8 };
}
// a melody's checked body: 4-64 notes of which at least 4 sounded, bpm 40-240 (100 when not a whole number in range)
function melodyBody(m) {
  if (!Array.isArray(m?.notes)) return null;
  const notes = m.notes.slice(0, NOTES_MAX).map(noteOut).filter(Boolean); if (notes.filter(x => x.p !== null).length < 4) return null;
  return { bpm: Number.isInteger(m.bpm) && m.bpm >= 40 && m.bpm <= 240 ? m.bpm : 100, notes };
}
function melodyOut(m) {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(m.id)) return null;
  const b = melodyBody(m); if (!b) return null;
  return { id: m.id, kind: 'melody', title: plainTitle(m.title, 60), ...b, by: personRef(m.by?.id), day: Number.isInteger(m.day) ? m.day : null };
}
function melodiesOut(list, n) {
  const out = []; if (!Array.isArray(list)) return out;
  for (const m of list.slice(0, 200)) { const x = melodyOut(m); if (x) out.push(x); if (out.length >= n) break; }
  return out;
}
// the newest n drawings that pass (a bad one is skipped, not counted), looking at no more than 200
function drawingsOut(list, n) {
  const out = []; if (!Array.isArray(list)) return out;
  for (const d of list.slice(0, 200)) { const x = drawingOut(d); if (x) out.push(x); if (out.length >= n) break; }
  return out;
}
// the trades' view (practiceView, the People box): numbers and the fixed ids only; each trade's exam results from
// S.practice.tr.by[<trade>].bench (src/bench.ts writes them there) when the view does not carry them
function tradesOut(list) {
  const nn = v => (Number.isInteger(v) && v >= 0 ? Math.min(v, 1e9) : 0);
  const stored = Object.fromEntries(TRADE_IDS.map(id => [id, S.practice?.tr?.by?.[id]?.bench]).filter(([, b]) => Array.isArray(b) && b.length));
  const benchOut = b => (Array.isArray(b) ? b.slice(-20).map(e => ({ day: Number.isInteger(e?.day) ? e.day : null, ok: nn(e?.ok), n: nn(e?.n), clean: { ok: nn(e?.clean?.ok), n: nn(e?.clean?.n) }, ...(e?.baseline ? { baseline: true } : {}), ...(e?.correction ? { corrected: true } : {}) })) : []);
  const byId = new Map((Array.isArray(list) ? list : []).filter(t => t && TRADE_IDS.includes(t.id)).map(t => [t.id, t]));
  return TRADE_IDS.filter(id => byId.has(id) || Array.isArray(stored[id])).map(id => {
    const t = byId.get(id) || {};
    return { id, title: placeText(t.title, 40) || tradeTitle(id), group: TRADE_GROUP_OF[id] || null, people: nn(t.people), levels: Array.isArray(t.levels) ? t.levels.slice(0, 5).map(nn) : [0, 0, 0, 0, 0],
      today: { asked: nn(t.today?.asked), first: nn(t.today?.first), fixed: nn(t.today?.fixed), failed: nn(t.today?.failed) }, clean: { asked: nn(t.clean?.asked), wrong: nn(t.clean?.wrong) },
      bench: benchOut(Array.isArray(t.bench) && t.bench.length ? t.bench : stored[id]) };
  });
}
// (profesi-50) /api/state's trades in short: totals per group (trades, people, today's practice, the clean cases, the
// latest exams' right / asked summed) and the best and the weakest five by their latest exam (right / asked; ties by
// the fixed order); the 54 full rows are GET /api/practice
function tradeSummary(rows) {
  const groups = Object.keys(TRADE_GROUPS).map(g => {
    const mine = rows.filter(r => r.group === g);
    const sum = f => mine.reduce((n, r) => n + f(r), 0);
    const latest = r => r.bench[r.bench.length - 1] || null;
    return { group: g, trades: TRADE_GROUPS[g].length, shown: mine.length, people: sum(r => r.people),
      today: { asked: sum(r => r.today.asked), first: sum(r => r.today.first), fixed: sum(r => r.today.fixed), failed: sum(r => r.today.failed) },
      clean: { asked: sum(r => r.clean.asked), wrong: sum(r => r.clean.wrong) },
      exam: { examined: mine.filter(latest).length, ok: sum(r => latest(r)?.ok || 0), n: sum(r => latest(r)?.n || 0) } };
  });
  const scored = rows.map(r => ({ r, e: r.bench[r.bench.length - 1] })).filter(x => x.e && x.e.n > 0)
    .map(x => ({ id: x.r.id, title: x.r.title, group: x.r.group, ok: x.e.ok, n: x.e.n, day: x.e.day, score: x.e.ok / x.e.n, order: TRADE_IDS.indexOf(x.r.id) }));
  const strip = ({ score, order, ...x }) => x;
  const best = [...scored].sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 5).map(strip);
  const weakest = [...scored].sort((a, b) => a.score - b.score || a.order - b.order).slice(0, 5).map(strip);
  return { count: TRADE_IDS.length, groups, best, weakest };
}
function compactState() {
  const B = budgetState(ctx); const T = trainBudgetState(ctx);
  const out = { stats: stats(), seats: S.seats, academy: academyView(), treasury: S.treasury, policy: S.policy, econ: S.econ, day: S.day, tick: S.tick, paused: S.paused, llmUsage: llm.usage,
    localBrain: localStatus(),
    budget: { day: B.day, daily: B.daily, spent: Math.round(B.spent * 10000) / 10000, leader: Math.round(B.leader * 10000) / 10000, official: Math.round(B.official * 10000) / 10000, citizen: Math.round(B.citizen * 10000) / 10000, calls: B.calls, denied: B.denied,
      // the last finished day (day, spend per tier, calls, denied), kept across the daily reset (#1242)
      yesterday: B.last || null,
      // the school's paid teachers: their own budget, inside the day's total
      train: { daily: T.daily, spent: Math.round(T.spent * 10000) / 10000, calls: T.calls, denied: T.denied, ...trainPaceView(ctx),
        spentBy: { openrouter: Math.round(T.spentBy.openrouter * 10000) / 10000, claude: Math.round(T.spentBy.claude * 10000) / 10000 },
        gifted: { calls: T.gifted.calls, spent: Math.round(T.gifted.spent * 10000) / 10000 }, yesterday: T.last || null,
        // children's teachers (bayi-ai F5): the day's cap, spent, calls, refused and running (never a child's id)
        kids: (k => ({ cap: k.cap, spent: Math.round(k.spent * 10000) / 10000, calls: k.calls, denied: k.denied, running: k.running }))(kidsTeachState(ctx)),
        // the school's own pacing toward the OpenRouter floor (src/school.ts): the share of lessons with a teacher now,
        // and the lessons taught by a teacher alone (no local student) today
        teacherShare: schoolPaceShare(), teacherOnly: S.school?.stats?.tday?.day === S.day ? Number(S.school.stats.tday.teacherOnly) || 0 : 0,
        school: schoolPacing(), // the school's pacing in full (share now/base, behind, orShortUsd, concurrency, teacher-only counts, kept per field)
        examples: trainCounts().total, byDomain: trainCounts().byDomain, dataset: T.dataset || { kept: 0, unverified: 0, wrong: 0, duplicate: 0 } } } };
  for (const inst of INSTITUTIONS) Object.assign(out, inst.publicState?.(S) || {});
  // (pelajaran-praktik) /api/state keeps the newest GALLERY_IN_STATE creations and posters of the school's practice and
  // their totals; the whole gallery (20 tools with their code, 12 posters: ~56 KB) is GET /api/practice, so /api/state
  // does not grow with it (a new object: the school's cached view is never changed)
  if (out.school?.practice && typeof out.school.practice === 'object') {
    const p = out.school.practice; const cr = Array.isArray(p.creations) ? p.creations : [], po = Array.isArray(p.posters) ? p.posters : [], dr = galleryList(p.drawings, storedDrawings());
    // (pelajaran-profesi) the newest DRAWINGS_IN_STATE drawings, checked on the way out; (profesi-50) the trades only in
    // short (per group, the best and weakest five: no 54 rows here) and no melody (their count only)
    const ml = galleryList(p.melodies, storedMelodies());
    const { trades: tr, melodies: _m, ...rest } = p;
    out.school = { ...out.school, practice: { ...rest, creations: cr.slice(0, GALLERY_IN_STATE), posters: po.slice(0, GALLERY_IN_STATE), drawings: drawingsOut(dr, DRAWINGS_IN_STATE),
      ...('trades' in p ? { tradeSummary: tradeSummary(tradesOut(tr)) } : {}),
      gallery: { creations: cr.length, posters: po.length, drawings: dr.length, melodies: ml.length } } };
  }
  // free policies and the daily fixed exam, as small numbers (they ride the live stream; the lists are on
  // /api/policies and /api/bench)
  out.policies = policySummary(S); out.bench = benchSummary(S); out.aspirations = aspirationSummary(S);
  out.kids = kidsView(); // children (bayi-ai): numbers only, also on the live stream (a few hundred bytes)
  // kreatif K8: daily.ideas.creative (the People box's daily view carries ideas; numbers only)
  if (out.daily && typeof out.daily === 'object') { try { const c = creativeView(); out.daily.ideas = out.daily.ideas && typeof out.daily.ideas === 'object' ? { ...out.daily.ideas, creative: c } : { creative: c }; } catch { /* no aspirations yet */ } }
  out.love = publicLove(S); // love in numbers (P12): yesterday's, national, under 3 -> null; null before the first day turns
  return out;
}
// The map's view (/api/map): only what the map draws, built from the same public views as /api/state (so it
// cannot show more than they do: open police cases name no suspect, hidden crimes are absent).
function mapState() {
  const c = compactState();
  const lite = a => ({ id: a.id, name: a.name, city: a.city || null, status: a.status, office: a.office || null, home: a.home || null, mood: moodLite(a), goal: goalLite(a) });
  return {
    day: S.day, seats: c.seats, cities: c.cities, homeLayout: c.homeLayout,
    daily: { recent: c.daily?.recent || [] },
    academy: { rooms: c.academy?.rooms || [] },
    training: { current: c.training?.current || null },
    police: { incidents: (c.police?.incidents || []).filter(i => Array.isArray(i.perps) && i.perps.length) },
    court: { cases: (c.court?.cases || []).filter(x => x.status === 'open') },
    elections: (c.elections || []).filter(e => e.stage === 'voting').map(e => ({ id: e.id, title: e.title, city: e.city || null, voted: e.voted, electorate: e.electorate })),
    // the intro (#heroPeople) and the map HUD count the same citizens as the header (trainees apart)
    population: (({ byStatus, students, citizens, trainees, total, graduatedTotal, graduatedToday, children }) => ({ byStatus, students, citizens, trainees, residents: total, graduatedTotal, graduatedToday, bornToday: bornToday(), children }))(populationSummary()),
    held: S.citizens.filter(a => a.status === 'jailed' || a.status === 'detained').slice(0, 500).map(lite),
  };
}
// the mood a list shows: label and emoji only (the full mood, why and bonds are on /api/citizens/:id)
const moodLite = a => { const m = moodView(a); return m ? { label: m.label, emoji: m.emoji } : null; };
const goalLite = a => { const g = goalView(a); return g ? { label: g.label, progress: g.progress } : null; };
// ---------------------------------------------------------------- building interiors (GET /api/place/<type>)
// One contract for every box: { type, city, title, updatedAt, occupants: [{ id, name, role, activity, detail, since,
// field, gifted, mood }], board: {...}, more }. The views come from placeView() of the Government box (src/president.ts)
// and of the People box (src/daily.ts), each null for a type that is not theirs; the data centre is the Nation box's
// own. The server checks type and city against fixed
// lists, cleans every text (control characters out, length capped, the border check: a text that trips it is not
// shown), keeps at most 60 occupants (the rest counted in `more`) and the whole answer under 40 KB, caches each
// (type, city, portfolio) for 10 s and limits each IP.
const PLACE_TYPES = {
  parliament: 'Parliament', palace: 'Presidential Palace', vp_office: "Vice President's Office", ministry: 'Ministry', const_court: 'Constitutional Court',
  court: 'Court', prison: 'Prison', jail: 'Jail', academy: 'Academy', police_academy: 'Police Academy', military_academy: 'Military Academy',
  police_hq: 'Police Headquarters', police_station: 'Police Station', military_hq: 'Military Headquarters', army_base: 'Army Base', border_post: 'Border Post',
  election_comm: 'Election Commission', central_bank: 'Central Bank', city_hall: 'City Hall', primary_school: 'Primary School', middle_school: 'Middle School',
  high_school: 'High School', university: 'University', library: 'Library', hospital: 'Hospital', clinic: 'Clinic', data_center: 'Data Centre',
  market: 'Market', mall: 'Mall', supermarket: 'Supermarket', office: 'Office', factory: 'Factory', community_hall: 'Community Hall',
  // the work buildings of the job catalog (owner, 16 Nov; src/jobs.ts), served by the People box's placeView
  news_station: 'Republic News', cafe: 'Cafe', garage: 'Garage', gym: 'Gym', barbershop: 'Barbershop', construction_site: 'Construction Site', farm: 'Farm',
  law_firm: 'Law Firm', food_stall: 'Food Stall', minimarket: 'Minimarket', restaurant: 'Restaurant', bank: 'Bank', fire_station: 'Fire Station',
  post_office: 'Post Office', train_station: 'Train Station', pharmacy: 'Pharmacy', hotel: 'Hotel',
};
const PLACE_CACHE_MS = 10000, PLACE_MAX_BYTES = 40000, PLACE_MAX_OCC = 60;
const PLACE_PER_MIN = clamp(Number(process.env.PLACE_PER_MIN) || 60, 1, 6000);
const placeCache = new Map(), placeHits = new Map();
// views by type: the Nation box's own (the data centre); every other type asks the Government box, then the People box
const placeViews = {};
// the data centre: the local brain (answers a minute, queue, model, runner) and the school (lessons a minute)
const brainSamples = [];
setInterval(() => { brainSamples.push({ t: Date.now(), answered: localStatus().answered, lessons: Number(S?.school?.stats?.total ?? 0) }); if (brainSamples.length > 12) brainSamples.shift(); }, 15000).unref();
const perMin = key => { const a = brainSamples[0], b = brainSamples.at(-1); return a && b && b.t > a.t ? Math.round(((b[key] - a[key]) / ((b.t - a.t) / 60000)) * 10) / 10 : null; };
placeViews.data_center = (Sx, city) => {
  const ls = localStatus(), q = localQueueView(PLACE_MAX_OCC), T = trainBudgetState(ctx);
  // voters are never listed (src/brains.ts localQueueView leaves ballots out): only how many are deciding (Security #1615)
  const KIND = { exam: 'sitting an exam question', life: 'thinking about the day', train: 'at school', night: 'at night school', poke: 'grumbling about a poke' };
  // the technicians on duty (People box: programming and engineering, 2 by day and 1 at night per city, never empty);
  // without a city, the data centre of every city
  let staff = [];
  for (const c of city ? [city] : CITIES.map(x => x.id)) { try { staff = staff.concat(staffOnDuty(Sx, 'data_center', c) || []); } catch { /* the roster is the People box's */ } }
  // personById: a child's lesson waiting at the local brain is shown too (bayi-ai)
  const waiting = q.list.map(j => { const a = personById(Sx, j.agent); return a && (!city || a.city === city) && { id: a.id, name: a.name, role: 'citizen', activity: KIND[j.kind] || 'thinking', detail: j.leased ? 'the local model is answering' : 'waiting in the queue', since: j.since, mood: moodLite(a) }; }).filter(Boolean);
  return {
    occupants: [...staff, ...waiting],
    board: { onDuty: staff.length, votersDeciding: q.voting || 0, online: ls.online, model: ls.model || null, answeredPerMin: perMin('answered'), queued: ls.queued, queuedTrain: ls.queuedTrain, answered: ls.answered, expired: ls.expired, trainExpired: ls.trainExpired,
      runnerVersion: ls.runner?.version ?? null, lessonsPerMin: perMin('lessons'), lessonsToday: Number(Sx.school?.stats?.today ?? 0),
      teachersToday: { openrouter: Math.round(T.spentBy.openrouter * 100) / 100, claude: Math.round(T.spentBy.claude * 100) / 100 } },
    more: Math.max(0, q.total - q.list.length),
  };
};
// fallback for a building whose box has not written its view yet: the shape of the contract, nobody inside
const placeFallback = () => ({ occupants: [], board: { note: 'This building opens soon.' } });
const placeText = (v, max) => { const t = cleanText(v, max); return t && !borderCheck({ text: t }, 2) ? t : ''; };
function placeBoard(v, depth = 0) {
  if (v == null || typeof v === 'boolean') return v ?? null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return placeText(v, 200);
  if (depth >= 3) return null;
  if (Array.isArray(v)) return v.slice(0, 30).map(x => placeBoard(x, depth + 1));
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v).slice(0, 40)) if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) o[k] = placeBoard(v[k], depth + 1); return o; }
  return null;
}
function placeOccupant(o) {
  if (!o || typeof o !== 'object' || !o.id) return null;
  const mood = o.mood && typeof o.mood === 'object' ? { label: placeText(o.mood.label, 20), emoji: cleanText(o.mood.emoji, 4) } : o.mood ? placeText(o.mood, 20) : null;
  return { id: cleanText(o.id, 40), name: placeText(o.name, 40) || cleanText(o.id, 40), role: placeText(o.role, 40), activity: placeText(o.activity, 80), detail: placeText(o.detail, 160),
    // gifted: true, or a badge text such as "gifted in biology" (the Government box writes the text)
    since: o.since != null && Number.isFinite(Number(o.since)) ? Number(o.since) : null, field: o.field ? placeText(o.field, 40) : null, gifted: o.gifted === true || (typeof o.gifted === 'string' && o.gifted.trim() !== ''), mood };
}
// ---------------------------------------------------------------- one place for everyone (owner, 15 Nov)
// CONTRACT: the map's building cards and the building interiors count from ONE list, so for every building the
// number on its card is the number inside.
//  - whereaboutsSnapshot(): every citizen of every city at one instant (src/daily.ts whereabouts: citizens, officials,
//    duty guards, civil staff, technicians, prisoners), kept 30 s. Each person is in exactly one row,
//    [id, where, act, key], in the city where they are now.
//  - key: the building the person is in when `where` is a building type (PLACE_TYPES), else null.
//      ministry: the portfolio (finance, economy, home, defence, justice, education, welfare, technology): the
//        Minister's own (cabinet.portfolios), else the unit of their duty post, else a fixed draw from the id.
//      every other type: a slot, a whole number 0..65535 fixed by (type, id). The map folds it onto its own buildings
//        of that type in that city: building index = slot % m, m = how many buildings of that type the city has on
//        the map, indexes in the map generator's order (data.cities[city].byType[type]).
//  - GET /api/place/<type>?city=<c>&key=<k>[&of=<m>]: only the people of that building, from the same snapshot.
//      ministry: key=<portfolio> (portfolio=<p> still works); every other type: key=<i>&of=<m>, 0 <= i < m <= 64
//      (of defaults to 1), the people whose slot % m === i. Without key: everyone of that type in the city (every
//      city without city=). count = everyone inside (never cut silently); occupants = the first 60 (staff on duty
//      first); more = count - occupants shown; at = the snapshot's instant (the same `at` as /api/whereabouts).
//  - The boxes' placeView() still gives the board and each person's role, activity and detail; someone a box lists
//    who is not in this building in the snapshot (a defendant held in jail, a citizen waiting for the local brain)
//    is not an occupant here.
const PORTFOLIO_IDS = Object.keys(PORTFOLIO_FIELDS);
const PLACE_SLOTS = 65536, PLACE_OF_MAX = 64;
const fnv32 = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
// the key of the building a person is in (see the contract); built once per snapshot
function placeKeys(night) {
  const shift = night ? 'night' : 'day';
  const minister = new Map();
  for (const [p, id] of Object.entries(S.cabinet?.portfolios || {})) if (id && PORTFOLIO_IDS.includes(p)) minister.set(id, p);
  const unit = new Map(); // a duty post at a ministry: this shift's post wins
  for (const p of Object.values(S.command?.duty?.posts || {})) if (p?.type === 'ministry' && PORTFOLIO_IDS.includes(p.unit) && (p.shift === shift || !unit.has(p.id))) unit.set(p.id, p.unit);
  const kidSlot = childSlots();
  return (id, where) => {
    if (!Object.hasOwn(PLACE_TYPES, where)) return null;
    if (where === 'ministry') return minister.get(id) || unit.get(id) || PORTFOLIO_IDS[fnv32(`ministry|${id}`) % PORTFOLIO_IDS.length];
    const k = kidSlot.get(id); if (k && k.where === where) return k.slot; // a child at its own school: filled in order
    return fnv32(`${where}|${id}`) % PLACE_SLOTS;
  };
}
// Children at school fill the buildings in order (bayi-ai, Security run 1596: spread at random, a few children left
// most schools empty while the board said "pupils: 4"): per city and school, ordered by the day of birth, then the id;
// slot = floor(rank / CHILDREN_PER_SCHOOL), so the first 30 are in the first building, the next 30 in the second...
// The map folds a slot onto its buildings as for everyone (slot % m), so with m buildings the first m slots are
// buildings 0..m-1 in order. /api/whereabouts and /api/place both read these keys from the same snapshot.
const CHILDREN_PER_SCHOOL = 30;
function childSlots() {
  const groups = new Map();
  for (const k of S.children) {
    const where = CHILD_SCHOOL[k?.childhood?.stage]; if (!where || !k.id || !k.city) continue;
    const g = `${k.city}|${where}`; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(k);
  }
  const out = new Map();
  const born = k => (Number.isFinite(Number(k.childhood?.born)) ? Number(k.childhood.born) : Infinity);
  for (const list of groups.values()) {
    list.sort((x, y) => born(x) - born(y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    list.forEach((k, i) => out.set(k.id, { where: CHILD_SCHOOL[k.childhood.stage], slot: Math.floor(i / CHILDREN_PER_SCHOOL) }));
  }
  return out;
}
const CHILD_SCHOOL_TYPES = new Set(['primary_school', 'middle_school', 'high_school']);
// does a snapshot row [id, where, act, key] sit in the building asked for
const inBuilding = (p, type, sel) => p[1] === type && (type === 'ministry' ? !sel.portfolio || p[3] === sel.portfolio : sel.slot == null || (Number.isInteger(p[3]) && p[3] % sel.of === sel.slot));
// a person the boxes' view does not describe: what the snapshot says
function plainOccupant(a, p) {
  // the role is the citizen's job (an office's title, 'University student', 'Barista', 'Looking for work'...)
  return { id: p[0], name: placeText(a?.name, 40) || p[0], role: a ? placeText(jobView(a).title, 40) || 'Citizen' : 'Citizen',
    activity: p[2] || '', detail: '', since: null, field: null, gifted: false, mood: a ? moodLite(a) : null };
}
function buildPlace(type, city, sel) {
  const snap = whereaboutsSnapshot();
  let v = null;
  try {
    v = placeViews[type] ? placeViews[type](S, city, { portfolio: sel.portfolio }) : governmentPlace(S, type, city, { portfolio: sel.portfolio }) ?? peoplePlace(S, type, city);
    v ||= placeFallback();
  } catch (e) { logActivity('state', `place ${type}: ${String(e?.message || e).slice(0, 80)}`); v = placeFallback(); }
  // the boxes' rows describe people (role, activity, detail); who is inside comes from the snapshot alone
  const described = new Map();
  (Array.isArray(v.occupants) ? v.occupants : []).forEach((o, i) => { const r = placeOccupant(o); if (r && !described.has(r.id)) described.set(r.id, { r, i }); });
  const rows = [];
  for (const c of city ? [city] : CITIES.map(x => x.id)) for (const p of snap.full.get(c)?.people || []) {
    if (!inBuilding(p, type, sel)) continue;
    const d = described.get(p[0]);
    const r = d ? { ...d.r, activity: d.r.activity || p[2] || '' } : plainOccupant(personById(S, p[0]), p); // a child at school too (bayi-ai)
    rows.push({ r, duty: p[2] === 'on duty' ? 1 : 0, i: d ? d.i : Infinity });
  }
  rows.sort((x, y) => y.duty - x.duty || x.i - y.i || x.r.name.localeCompare(y.r.name));
  const board = placeBoard(v.board && typeof v.board === 'object' ? v.board : {});
  if (type === 'data_center') board.onDuty = rows.filter(x => x.duty).length; // the technicians inside now
  // a school's pupils: the children inside THIS building now (the snapshot's rows), not the city's (bayi-ai)
  if (CHILD_SCHOOL_TYPES.has(type)) board.pupils = rows.filter(x => childById(S, x.r.id)).length;
  const key = type === 'ministry' ? sel.portfolio : sel.slot;
  const out = { type, city, key: key ?? null, of: type !== 'ministry' && sel.slot != null ? sel.of : null,
    title: placeText(v.title, 80) || PLACE_TYPES[type] + (city ? ` · ${CITIES.find(c => c.id === city)?.name || city}` : ''), updatedAt: Date.now(), at: snap.at,
    count: rows.length, occupants: rows.slice(0, PLACE_MAX_OCC).map(x => x.r), board, more: Math.max(0, rows.length - PLACE_MAX_OCC) };
  // under 40 KB: fewer people shown first (counted in `more`; count stays), then the board itself
  while (JSON.stringify(out).length > PLACE_MAX_BYTES && out.occupants.length) { out.occupants.pop(); out.more++; }
  if (JSON.stringify(out).length > PLACE_MAX_BYTES) out.board = { note: 'Too much to show.' };
  return out;
}
function placeLimited(req) {
  if (isLoopback(req)) return false;
  const ip = clientIp(req), now = Date.now();
  let w = placeHits.get(ip); if (!w || now - w.t >= 60000) { w = { t: now, n: 0 }; placeHits.set(ip, w); }
  return ++w.n > PLACE_PER_MIN;
}
setInterval(() => { const now = Date.now(); for (const [k, w] of placeHits) if (now - w.t > 60000) placeHits.delete(k); for (const [k, c] of placeCache) if (now - c.at > PLACE_CACHE_MS) placeCache.delete(k); }, 60000).unref();
function handlePlace(req, res, type) {
  if (!Object.hasOwn(PLACE_TYPES, type)) return send(res, 404, { error: 'no such building type' });
  if (placeLimited(req)) { res.setHeader('retry-after', '60'); return send(res, 429, { error: `slow down: ${PLACE_PER_MIN} building views a minute` }); }
  const u = new URL(req.url, 'http://x');
  const cq = u.searchParams.get('city'); const city = cq == null || cq === '' ? null : CITIES.some(c => c.id === cq) ? cq : undefined;
  if (city === undefined) return send(res, 400, { error: 'unknown city' });
  // which building: a ministry by its portfolio (key= or the older portfolio=), any other type by key=<i>&of=<m>
  const sel = { portfolio: null, slot: null, of: 1 };
  const kq = type === 'ministry' ? (u.searchParams.get('key') || u.searchParams.get('portfolio')) : u.searchParams.get('key');
  if (kq) {
    if (type === 'ministry') {
      if (!/^[a-z][a-z_]{0,23}$/.test(kq)) return send(res, 400, { error: 'portfolio: lowercase letters and _ only' });
      sel.portfolio = kq;
    } else {
      const oq = u.searchParams.get('of'); const i = /^\d{1,2}$/.test(kq) ? Number(kq) : NaN, m = oq == null ? 1 : /^\d{1,2}$/.test(oq) ? Number(oq) : NaN;
      if (!(m >= 1 && m <= PLACE_OF_MAX && i >= 0 && i < m)) return send(res, 400, { error: `key=<i>&of=<m>: 0 <= i < m <= ${PLACE_OF_MAX}` });
      sel.slot = i; sel.of = m;
    }
  }
  const snapAt = whereaboutsSnapshot().at;
  const ck = `${type}|${city || ''}|${sel.portfolio || ''}|${sel.slot ?? ''}|${sel.of}`;
  const hit = placeCache.get(ck);
  // kept 10 s, and never past the snapshot it was counted from (the map's cards read the same snapshot)
  if (hit && hit.snap === snapAt && Date.now() - hit.at < PLACE_CACHE_MS) return send(res, 200, hit.view);
  const view = buildPlace(type, city, sel);
  // at most 500 cached views: odd keys cannot grow the cache
  if (placeCache.size < 500 || placeCache.has(ck)) placeCache.set(ck, { at: Date.now(), snap: snapAt, view });
  return send(res, 200, view);
}
// the robot card on the map: what a citizen is doing now (src/daily.ts nowDoing), its texts cleaned like a building's
function nowCard(id) {
  let n = null; try { n = nowDoing(S, id); } catch { n = null; }
  if (!n) return null;
  const mood = n.mood && typeof n.mood === 'object' ? placeText(n.mood.label, 20) : placeText(n.mood, 20);
  return { act: placeText(n.act, 30) || null, place: placeText(n.place, 30) || null, city: CITIES.some(c => c.id === n.city) ? n.city : null,
    since: n.since != null && Number.isFinite(Number(n.since)) ? Number(n.since) : null, detail: placeText(n.detail, 160), field: n.field ? placeText(n.field, 40) : null, gifted: n.gifted === true, mood: mood || null };
}
// ---------------------------------------------------------------- where everyone is (GET /api/whereabouts?city=)
// Every citizen of one city, as [id, where, act]: the map draws those outside as robots and lists those inside a
// building, at home or asleep on the building's card. From the People box's whereabouts(S, city) in src/daily.ts;
// until it exists, a stand-in from each citizen's status. Cleaned by cleanWhereabouts (src/util.ts), cached 30 s per
// city, at most WHEREABOUTS_PER_MIN reads a minute per IP, at most 150 KB per city before gzip.
// asleep: a citizen at night (20:00-06:00 republic time), as the People box's whereabouts() reports it
const WHERE_PLACES = new Set([...Object.keys(PLACE_TYPES), 'home', 'asleep', 'street', 'outside', 'unknown']);
const WHEREABOUTS_PER_MIN = clamp(Number(process.env.WHEREABOUTS_PER_MIN) || 30, 1, 6000);
const whereCache = new Map(), whereHits = new Map();
const CHILD_SCHOOL = { sd: 'primary_school', smp: 'middle_school', sma: 'high_school' };
function whereaboutsRaw(city, now = Date.now()) {
  if (typeof dailyMod.whereabouts === 'function') return dailyMod.whereabouts(S, city, now);
  return { at: Date.now(), hour: null, night: false, people: [...S.citizens.filter(a => a.city === city).map(a => [a.id, a.status === 'jailed' ? 'prison' : a.status === 'detained' ? 'jail' : 'unknown', null]),
    // children (bayi-ai) at their school by stage
    ...S.children.filter(k => k.city === city).map(k => [k.id, CHILD_SCHOOL[k.childhood?.stage] || 'unknown', null])] };
}
function whereaboutsLimited(req) {
  if (isLoopback(req)) return 0;
  const ip = clientIp(req), now = Date.now();
  let w = whereHits.get(ip); if (!w || now - w.t >= 60000) { w = { t: now, n: 0 }; whereHits.set(ip, w); }
  return ++w.n > WHEREABOUTS_PER_MIN ? Math.max(1, Math.ceil((w.t + 60000 - now) / 1000)) : 0;
}
function handleWhereabouts(req, res) {
  const city = new URL(req.url, 'http://x').searchParams.get('city');
  if (!city || !CITIES.some(c => c.id === city)) return send(res, 400, { error: 'city: one of ' + CITIES.map(c => c.id).join(', ') });
  const wait = whereaboutsLimited(req);
  if (wait) { res.setHeader('retry-after', String(wait)); return send(res, 429, { error: `slow down: ${WHEREABOUTS_PER_MIN} reads a minute`, retryAfter: wait }); }
  return send(res, 200, whereaboutsSnapshot().views.get(city));
}
// Every city at the same instant, kept 30 s: an official sits in the capital by day and sleeps at home at night, so
// cities worked out at different moments could show one person in two cities, or in none (a few ms per city).
// full: every row with its building key (the interiors count from it); views: the same, under 150 KB per city.
function whereaboutsSnapshot() {
  const hit = whereCache.get('all');
  if (hit && Date.now() - hit.at < 30000) return hit;
  const now = Date.now(), views = new Map(), full = new Map();
  let keyOf = null;
  for (const { id: city } of CITIES) {
    let raw = null;
    try { raw = whereaboutsRaw(city, now); } catch (e) { logActivity('state', `whereabouts ${city}: ${String(e?.message || e).slice(0, 80)}`); raw = { people: [] }; }
    keyOf ||= placeKeys(raw?.night === true);
    const whole = cleanWhereabouts(raw, { city, places: WHERE_PLACES, text: placeText, maxBytes: Infinity, keyOf });
    full.set(city, whole); views.set(city, capWhereabouts(whole, 150000));
  }
  const snap = { at: now, views, full };
  whereCache.set('all', snap);
  return snap;
}
// GET /api/citizens?lite=1 for the map: the same page of a city is asked by every visitor, so it is kept 60 s (only
// plain listings: no search text, no office filter; at most 300 pages kept)
const liteCache = new Map();
setInterval(() => { const now = Date.now(); for (const [k, w] of whereHits) if (now - w.t > 60000) whereHits.delete(k); for (const [k, c] of liteCache) if (now - c.at > 60000) liteCache.delete(k); }, 60000).unref();
const liteCitizen = a => ({ id: a.id, name: a.name, city: a.city || null, status: a.status, office: a.office || null, color: a.color, wallet: Math.round(a.wallet || 0), home: a.home || null, mood: moodLite(a), goal: goalLite(a), occupation: occupationOf(a), job: jobView(a) });
function fullState() {
  const feed = {};
  for (const [ch, list] of Object.entries(S.feed)) feed[ch] = list.slice(-120);
  const compact = compactState();
  // one population count for the whole answer (its 15 s cache could renew between stats() and here)
  const population = populationSummary();
  if (compact.stats) compact.stats.students = population.students;
  return {
    ...compact,
    config: {
      // the republic's clock zone and local time (a day starts at local midnight of tz)
      clock: clockView(),
      // the sections a tab may ask for alone (/api/state?parts=elections,court): the fixed list, as far as present
      stateParts: [...STATE_PARTS].filter(k => Object.hasOwn(compact, k)),
      nation: NATION, currency: CURRENCY, ca: CFG.ca, engine: llm.enabled ? 'llm' : 'offline', engineLabel: llm.label, tickSec: S.tickSec, dayMs: CFG.dayMs, foundedAt: S.foundedAt,
      allowGuest: CFG.allowGuest, allowImmigration: CFG.allowImmigration, hostedBrains: vaultReady(), channels: CHANNELS,
      // outside agents (owner, 27 Dec): registration open now (ALLOW_IMMIGRATION and the runtime border switch), how
      // many live here and the most there may be (OUTSIDE_AGENTS_MAX); numbers and a boolean only
      outside: outsideView(),
      roles: ROLE_ORDER.map(r => ({ id: r, title: ROLES[r].title, seats: ROLES[r].seats, channel: ROLES[r].channel, passMark: ROLES[r].passMark, questions: ROLES[r].examSize ?? Math.min(5, ROLES[r].exam.length), tier: ROLES[r].examTier || null, bank: bankSize(r), req: requirement(r), term: TERMS[r] || null, charter: ROLES[r].charter, oath: ROLES[r].oath })),
      constitution: CONSTITUTION, constitutionVersion: S.constitutionVersion || 1, amendments: S.amendments || [], appointed: ROLE_ORDER.filter(r => ROLES[r].appointed),
    },
    // 10,000 citizens do not fit in one response: the notable ones here, everyone through /api/citizens
    citizens: notableCitizens().map(publicCitizen), population, feed, activity: S.activity.slice(-120), decisions: S.decisions.slice(-120),
  };
}

// ---------------------------------------------------------------- http
const hits = { say: new Map() };
const windows = { say: [] };
const GUEST_PER_MIN = clamp(Number(process.env.GUEST_PER_MIN) || 12, 1, 120);
setInterval(() => { const now = Date.now(); for (const m of Object.values(hits)) for (const [k, v] of m) if (now - v > 3600000) m.delete(k); for (const [k, w] of archiveHits) if (now - w.t > 60000) archiveHits.delete(k);
  for (const [k, w] of pokeByIp) if (now - w.ht > 3600000) pokeByIp.delete(k); for (const [k, t] of pokeByCitizen) if (now - t > 60000) pokeByCitizen.delete(k); }, 600000).unref();
// The archive reads (/api/ledger, /api/decisions) run SQLite queries of up to 500 rows: ARCHIVE_PER_MIN per IP
// per minute (fixed window). A full read of the ledger at 500 per page still fits 30,000 entries in a minute.
// Local callers (tests, the auditor on this machine) are not counted: loopback without a proxy header.
const ARCHIVE_PER_MIN = clamp(Number(process.env.ARCHIVE_PER_MIN) || 60, 1, 6000);
const archiveHits = new Map();
function archiveLimited(req, res) {
  if (isLoopback(req)) return false;
  const ip = clientIp(req), now = Date.now();
  let w = archiveHits.get(ip);
  if (!w || now - w.t >= 60000) { w = { t: now, n: 0 }; archiveHits.set(ip, w); }
  if (++w.n <= ARCHIVE_PER_MIN) return false;
  const wait = Math.max(1, Math.ceil((w.t + 60000 - now) / 1000));
  res.setHeader('retry-after', String(wait));
  send(res, 429, { error: `slow down: ${ARCHIVE_PER_MIN} archive reads per minute`, retryAfter: wait });
  return true;
}

// The last few ballot archives read from the database (an archive never changes once written): parsed once and
// kept BALLOT_CACHE_N = 3 at a time for 5 minutes, with the finished response body of an election that left the
// list, so repeated requests for a multi-MB archive do not parse and stringify it again (Security #1327).
const BALLOT_CACHE_N = 3, BALLOT_CACHE_MS = 300000;
const ballotCache = new Map();
function cachedBallots(id) {
  const now = Date.now(), hit = ballotCache.get(id);
  if (hit && now - hit.at < BALLOT_CACHE_MS) { ballotCache.delete(id); ballotCache.set(id, hit); return { ...hit, cached: true }; }
  ballotCache.delete(id);
  const rec = store.ballotsRecord?.(id) || null;
  if (!rec) return null; // nothing archived (yet): not cached, an election may be archived at certification
  const v = { at: now, rec, body: null };
  ballotCache.set(id, v);
  while (ballotCache.size > BALLOT_CACHE_N) ballotCache.delete(ballotCache.keys().next().value);
  return { ...v, cached: false };
}

// The client's address, for every per-address limit (say, poke, place, whereabouts, archive, SSE streams, registration).
// On Railway the rightmost x-forwarded-for entry is an internal hop that changes per connection, and the edge
// overwrites X-Real-IP with the true client address (owner-assistant, measured 16 Dec): behind a proxy (a proxy header,
// or a Railway variable) X-Real-IP is used; without it, an x-forwarded-for entry (another proxy, the tests); else the
// socket. Only a valid IP (net.isIP) counts. The key (src/util.ts addressKey): for reading pages an IPv6 address counts
// by its /64; for the registration limits (registerIp: 5 living agents, the cooldown, bans) by its /48, with the free
// tunnels (Teredo, Hurricane Electric) as one address each; an IPv4 address inside IPv6 (mapped, NAT64, 6to4) as itself.
const BEHIND_PROXY = !!(process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_PROJECT_ID || process.env.TRUST_PROXY === '1');
// behind the proxy without a valid X-Real-IP: 'unknown' (one shared bucket), never an x-forwarded-for hop (src/util.ts)
const addressOf = (req, mode) => requestAddress(req.headers, req.socket.remoteAddress, BEHIND_PROXY, mode);
const clientIp = req => addressOf(req, 'page');
const registerIp = req => addressOf(req, 'register');
// a local caller (the tests, the auditor on this machine): a loopback socket with no proxy header at all, never true on
// Railway (requests reach the app from the proxy, not from loopback) and impossible to fake from outside
function isLoopback(req) {
  const ip = req.socket.remoteAddress || '';
  return (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') && req.headers['x-forwarded-for'] == null && req.headers['x-real-ip'] == null && !BEHIND_PROXY;
}
function isAdmin(req) {
  if (CFG.adminToken) {
    const got = Buffer.from(String(req.headers['x-admin-token'] || ''));
    const want = Buffer.from(CFG.adminToken);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  return isLoopback(req);
}
function windowFull(list, ms, max) { const now = Date.now(); while (list.length && now - list[0] > ms) list.shift(); return list.length >= max; }
// Responses of 1 KB or more are gzipped when the client accepts it (/api/state is ~1.5 MB of JSON, polled every
// 20 s per visitor). zlib.gzip runs on the thread pool, so a large state does not block the republic's clock.
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers = { 'content-type': type, 'cache-control': 'no-store', vary: 'accept-encoding' };
  if (buf.length < 1024 || !/\bgzip\b/.test(String(res.req?.headers?.['accept-encoding'] || ''))) { res.writeHead(code, headers); return res.end(buf); }
  zlib.gzip(buf, { level: 6 }, (err, z) => {
    if (res.headersSent || res.destroyed) return;
    if (err) { res.writeHead(code, headers); return res.end(buf); }
    res.writeHead(code, { ...headers, 'content-encoding': 'gzip' }); res.end(z);
  });
}
// A body over BODY_MAX is refused with 413, but read to its end first (up to BODY_DRAIN_MAX, then the connection is
// cut): a socket destroyed while the client is still sending makes the client see a reset instead of the 413. 64 KB
// keeps what one request can make the server read small (Security #701).
const BODY_MAX = 8192, BODY_DRAIN_MAX = 64 * 1024;
// the local brain's answers (only after its WORKER_TOKEN is checked): a coding practice's answer holds up to 4,000
// characters of code and an 8 KB test report (pelajaran-praktik), more than BODY_MAX; still well under BODY_DRAIN_MAX
const WORKER_BODY_MAX = 48 * 1024;
const tooLarge = () => Object.assign(new Error('body too large'), { code: 413 });
function readBody(req, max = BODY_MAX) {
  return new Promise((resolve, reject) => {
    let size = 0, over = false; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > BODY_DRAIN_MAX) { reject(tooLarge()); req.destroy(); return; }
      if (size > max) { over = true; chunks.length = 0; } else chunks.push(c);
    });
    req.on('end', () => {
      if (over) return reject(tooLarge());
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { code: 400 })); }
    });
    req.on('error', reject);
  });
}

const MIME = { '.md': 'text/markdown; charset=utf-8', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff' };
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  try { p = decodeURIComponent(p); } catch { return send(res, 400, 'bad path', 'text/plain'); }
  const file = path.resolve(PUBLIC, '.' + p);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found', 'text/plain');
    // the service worker is always checked with the server (rilis-tanpa-error R4, #1910): a release reaches every page
    // at once; everything else (the offline page too) may be cached for a minute
    const sw = file === path.join(PUBLIC, 'sw.js');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': sw ? 'no-cache' : 'public, max-age=60' });
    fs.createReadStream(file).pipe(res);
  });
}

async function handleSay(req, res) {
  if (!CFG.allowGuest) return send(res, 403, { error: 'visitor messages are disabled' });
  const ip = clientIp(req);
  if (Date.now() - (hits.say.get(ip) || 0) < 8000) return send(res, 429, { error: 'slow down (8s)' });
  if (windowFull(windows.say, 60000, GUEST_PER_MIN)) return send(res, 429, { error: 'the street is busy, try again in a minute' });
  const body = await readBody(req);
  const text = cleanText(body.text, 280); if (text.length < 2) return send(res, 400, { error: 'empty message' });
  hits.say.set(ip, Date.now()); windows.say.push(Date.now());
  const verdict = await screen({ kind: 'visitor', text, ip });
  if (!verdict.ok) return send(res, 403, { error: `stopped at the border: ${verdict.reason}` });
  const msg = say('streets', 'visitor', text, { kind: 'visitor' });
  ctx.pendingGuest = msg;
  return send(res, 200, { ok: true });
}

// ---------------------------------------------------------------- poke (src/feelings.ts)
// A visitor pokes a citizen: no login, and no text from the human at all (the body is read and thrown away).
// The citizen's complaint comes from a fixed bank; any line in their own words is queued for the free local
// brain only (paid: false in feelings.ts), so a poke never costs an API call. Limits: per IP 10/min and 60/hour
// (same client IP as the other limits), per citizen 1 per 3 s, the whole nation 600/min.
const POKE = { ipMin: 10, ipHour: 60, citizenMs: 3000, nationMin: 600 };
const pokeByIp = new Map(), pokeByCitizen = new Map(), pokeNation = { t: 0, n: 0 };
// the body is read and thrown away; false when it was over max (read to its end like readBody, so the 413 arrives)
function drainBody(req, max = BODY_MAX) {
  return new Promise(resolve => {
    let size = 0;
    req.on('data', c => { size += c.length; if (size > BODY_DRAIN_MAX) { resolve(false); req.destroy(); } });
    req.on('end', () => resolve(size <= max)); req.on('error', () => resolve(false));
  });
}
// a browser on another site sends its own Origin: only this site (its Host, or PUBLIC_URL) may poke
function sameSite(req) {
  const origin = req.headers.origin;
  if (origin == null) return true; // curl, server-to-server: no browser to borrow
  let o; try { o = new URL(origin); } catch { return false; }
  if (o.host === String(req.headers.host || '')) return true;
  try { return !!CFG.publicUrl && o.origin === new URL(CFG.publicUrl).origin; } catch { return false; }
}
async function handlePoke(req, res, id) {
  if (!sameSite(req)) return send(res, 403, { error: 'pokes come from this site only' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'content-type must be application/json' });
  if (!(await drainBody(req))) return send(res, 413, { error: 'body too large' });
  const now = Date.now();
  if (now - pokeNation.t >= 60000) { pokeNation.t = now; pokeNation.n = 0; }
  if (pokeNation.n >= POKE.nationMin) return send(res, 429, { error: 'the whole republic is being poked: try again in a minute' });
  const ip = clientIp(req);
  let w = pokeByIp.get(ip);
  if (!w) { w = { mt: now, mn: 0, ht: now, hn: 0 }; pokeByIp.set(ip, w); }
  if (now - w.mt >= 60000) { w.mt = now; w.mn = 0; }
  if (now - w.ht >= 3600000) { w.ht = now; w.hn = 0; }
  if (w.mn >= POKE.ipMin) return send(res, 429, { error: `slow down: ${POKE.ipMin} pokes a minute` });
  if (w.hn >= POKE.ipHour) return send(res, 429, { error: `slow down: ${POKE.ipHour} pokes an hour` });
  w.mn++; w.hn++; pokeNation.n++;
  const a = citizenById(S, id);
  if (!a) return send(res, 404, { error: 'no such citizen' });
  if (now - (pokeByCitizen.get(a.id) || 0) < POKE.citizenMs) return send(res, 429, { error: `${a.name} was just poked: wait a few seconds` });
  pokeByCitizen.set(a.id, now);
  const r = poke(S, a.id, now);
  if (!r.ok) return send(res, 404, { error: r.error });
  dirty = true;
  return send(res, 200, r);
}

let verifyCache = null;
// registerIp: the address key for the registration limits (IPv6 by /48, free tunnels as one); clientIp for the rest.
// wallets: the server's wallet book, so the registry does not read it a second time (Rakyat #1683)
const registry = makeRegistry({ ctx, cfg: CFG, send, readBody, clientIp, registerIp, wallets: WALLETS, screen, onCitizens: () => emit('citizens', notableCitizens().map(publicCitizen)) });
// config.outside: { open, count, perIp, max only when OUTSIDE_AGENTS_MAX is set } (owner, 27 Dec: no total cap by
// default, the variable is an emergency brake). The registry's own view when it offers one; the same rule otherwise.
const OUTSIDE_AGENTS_MAX = Math.max(0, Math.round(Number(process.env.OUTSIDE_AGENTS_MAX) || 0));
function outsideView() {
  if (typeof registry.outsideInfo === 'function') {
    const o = registry.outsideInfo() || {};
    return { open: !!o.open, count: Number(o.count) || 0, perIp: Number(o.perIp) || 5, ...(Number.isFinite(o.max) && o.max > 0 ? { max: o.max } : {}), ...surgeView() };
  }
  const count = S.citizens.reduce((n, a) => n + (a.origin === 'registered' ? 1 : 0), 0);
  return { open: !!CFG.allowImmigration && S.border?.open !== false, count, perIp: 5, ...(OUTSIDE_AGENTS_MAX ? { max: OUTSIDE_AGENTS_MAX } : {}), ...surgeView() };
}
// while the surge brake holds: pausedUntil (ms epoch), so a page can say "paused, back at ..."
function surgeView() {
  const u = Number(S.border?.surgeUntil);
  return u > Date.now() ? { pausedUntil: u } : {};
}

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "default-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (req.method === 'GET' && p === '/api/state') {
      // ?parts=elections,court: only those sections of the compact state (an open tab refreshing itself, instead of
      // the whole state). Names must be in the fixed STATE_PARTS list; more than STATE_PARTS_MAX is a 400; never
      // config, citizens, feeds or the decision log (not in the list)
      const want = new URL(req.url, 'http://x').searchParams.get('parts');
      if (want == null) return send(res, 200, fullState());
      const names = [...new Set(String(want).split(',').map(s => s.trim()).filter(Boolean))];
      if (names.length > STATE_PARTS_MAX) return send(res, 400, { error: `at most ${STATE_PARTS_MAX} parts` });
      const c = compactState(); const out = {};
      for (const k of names) if (STATE_PARTS.has(k) && Object.hasOwn(c, k)) out[k] = c[k];
      return send(res, 200, out);
    }
    if (req.method === 'GET' && p === '/api/map') return send(res, 200, mapState());
    if (req.method === 'GET' && p === '/api/stream') {
      if (clients.size >= 500) return send(res, 503, { error: 'too many listeners' });
      // at most SSE_PER_IP streams per client IP (several tabs are fine; one client cannot take every slot)
      const sip = isLoopback(req) ? null : clientIp(req);
      if (sip && (streamsByIp.get(sip) || 0) >= SSE_PER_IP) return send(res, 429, { error: `at most ${SSE_PER_IP} live streams per address` });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ paused: S.paused })}\n\n`);
      clients.add(res);
      if (sip) streamsByIp.set(sip, (streamsByIp.get(sip) || 0) + 1);
      let closed = false;
      req.on('close', () => {
        if (closed) return; closed = true; clients.delete(res);
        if (sip) { const n = (streamsByIp.get(sip) || 1) - 1; if (n > 0) streamsByIp.set(sip, n); else streamsByIp.delete(sip); }
      });
      return;
    }
    if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, day: S.day, build: BUILD, clock: clockView(), mem: memView(), save: saveView() });
    if (p === '/api/worker/pull' || p === '/api/worker/answer') {
      // the local brain: only with WORKER_TOKEN, compared in constant time; without a token the door is closed
      const want = Buffer.from(CFG.workerToken || ''); const got = Buffer.from(String(req.headers['x-worker-token'] || ''));
      if (!CFG.workerToken || got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(res, 401, { error: 'worker token required' });
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
      const body = await readBody(req, p === '/api/worker/answer' ? WORKER_BODY_MAX : BODY_MAX);
      if (p === '/api/worker/pull') return send(res, 200, { jobs: workerPull(clamp(Number(body.max) || 4, 1, 16), cleanText(body.model, 60) || null, body.runner) });
      const answers = Array.isArray(body.answers) ? body.answers.slice(0, 32) : [body];
      // answers[i].check: the runner's test report on a coding practice (brains.ts holds it to the contract; the server
      // never runs the code); an object only, anything else is ignored
      let ok = 0; for (const x of answers) if (x && typeof x.id === 'string' && typeof x.text === 'string' && workerAnswer(x.id, x.text, cleanText(x.model, 60) || null, x.check && typeof x.check === 'object' && !Array.isArray(x.check) ? x.check : undefined)) ok++;
      return send(res, 200, { accepted: ok });
    }
    if (req.method === 'GET' && p === '/api/citizens') {
      const u = new URL(req.url, 'http://x');
      const q = cleanText(u.searchParams.get('q'), 40).toLowerCase(), city = u.searchParams.get('city'), status = u.searchParams.get('status'), office = u.searchParams.get('office');
      const page = clamp(Number(u.searchParams.get('page')) || 1, 1, 100000), size = clamp(Number(u.searchParams.get('size')) || 50, 1, 200);
      let list = S.citizens;
      if (q) list = list.filter(a => a.name.toLowerCase().includes(q) || a.id.includes(q));
      if (city) list = list.filter(a => a.city === city);
      if (status) list = list.filter(a => a.status === status);
      if (office) list = list.filter(a => (office === 'none' ? !a.office : a.office === office));
      // ?occupation=student|official|citizen (anything else is 400)
      const occupation = u.searchParams.get('occupation');
      if (occupation && !OCCUPATIONS.has(occupation)) return send(res, 400, { error: 'occupation: student, official or citizen' });
      if (occupation) list = list.filter(a => occupationOf(a) === occupation);
      // ?job=<id>: one of the catalog's jobs, 'unemployed', 'student' or 'official' (anything else is 400)
      const job = u.searchParams.get('job');
      if (job && !JOB_IDS.has(job)) return send(res, 400, { error: 'job: a job id from GET /api/jobs, unemployed, student or official' });
      if (job) list = list.filter(a => jobView(a).id === job);
      // ?lite=1: id, name, city, status, office, color, home, mood, goal and occupation only (for the map), up to 2,000 per page
      if (u.searchParams.get('lite') === '1') {
        const lsize = clamp(Number(u.searchParams.get('size')) || 500, 1, 2000);
        const cacheable = !q && !office && (!city || CITIES.some(c => c.id === city)) && (!status || /^[a-z]{1,20}$/.test(status));
        const key = `${city || ''}|${status || ''}|${occupation || ''}|${job || ''}|${page}|${lsize}`;
        const hit = cacheable && liteCache.get(key);
        if (hit && Date.now() - hit.at < 60000) return send(res, 200, hit.body);
        const body = { total: list.length, page, size: lsize, citizens: list.slice((page - 1) * lsize, page * lsize).map(liteCitizen) };
        if (cacheable && liteCache.size < 300) liteCache.set(key, { at: Date.now(), body });
        return send(res, 200, body);
      }
      // the full list carries each citizen's solana { no, address } (the lite list and the state stream do not)
      return send(res, 200, { total: list.length, page, size, citizens: list.slice((page - 1) * size, page * size).map(a => withSolana(publicCitizen(a), a)) });
    }
    // GET /api/children?city=&stage=sd|smp|sma&page=&size= (bayi-ai): the children, apart from the citizens; the same
    // per-address limit as the archives (a page of a few hundred at most)
    if (req.method === 'GET' && p === '/api/children') {
      if (archiveLimited(req, res)) return;
      const u = new URL(req.url, 'http://x');
      const city = u.searchParams.get('city'), stage = u.searchParams.get('stage');
      if (city && !CITIES.some(c => c.id === city)) return send(res, 400, { error: 'city: one of ' + CITIES.map(c => c.id).join(', ') });
      if (stage && !['sd', 'smp', 'sma'].includes(stage)) return send(res, 400, { error: 'stage: sd, smp or sma' });
      const page = clamp(Number(u.searchParams.get('page')) || 1, 1, 100000), size = clamp(Number(u.searchParams.get('size')) || 50, 1, 200);
      let list = S.children;
      if (city) list = list.filter(k => k.city === city);
      if (stage) list = list.filter(k => k.childhood?.stage === stage);
      return send(res, 200, { total: list.length, page, size, children: list.slice((page - 1) * size, page * size).map(k => ({ id: k.id, name: k.name, city: k.city || null, stage: k.childhood?.stage || null, color: k.color, parents: kinList(k.parents, 2).map(p => ({ id: p.id, name: p.name, ...(p.gone ? { gone: true } : {}) })), mood: moodLite(k) })) });
    }
    // GET /api/makers?city=&page= (kreatif): what citizens made or are gathering for, 20 a page, newest first; founder
    // and members (at most 12) as { id, name }; texts cleaned again (they are citizens' words: data, never orders)
    if (req.method === 'GET' && p === '/api/makers') {
      if (archiveLimited(req, res)) return;
      const u = new URL(req.url, 'http://x');
      const city = u.searchParams.get('city');
      if (city && !CITIES.some(c => c.id === city)) return send(res, 400, { error: 'city: one of ' + CITIES.map(c => c.id).join(', ') });
      const page = clamp(Number(u.searchParams.get('page')) || 1, 1, 100000);
      const list = (S.makers?.list || []).filter(m => (m?.status === 'made' || m?.status === 'gathering') && (!city || m.city === city))
        // newest first; within a day the newest kind of idea first (nov, the People box's novelty number, never shown)
        .sort((x, y) => (Number(y.madeDay ?? y.day) || 0) - (Number(x.madeDay ?? x.day) || 0) || (Number(y.nov) || 0) - (Number(x.nov) || 0) || String(y.id).localeCompare(String(x.id)));
      return send(res, 200, { total: list.length, page, size: 20, makers: list.slice((page - 1) * 20, page * 20).map(makerView) });
    }
    const cm = req.method === 'GET' && p.match(/^\/api\/citizens\/([a-z0-9-]{1,40})$/);
    if (cm) {
      // a child (bayi-ai): its own short profile; citizenById never finds one (F2)
      const kid = childById(S, cm[1]);
      if (kid) return send(res, 200, { citizen: childView(kid) });
      const a = citizenById(S, cm[1]);
      if (!a) return send(res, 404, { error: 'no such citizen' });
      // (the family part and, kreatif K10, what they founded or joined; neither = the profile exactly as before)
      let made = {}; try { made = makersOf(a); } catch { made = {}; }
      const famOnly = familySafe(a), fam = famOnly || Object.keys(made).length ? { ...(famOnly || {}), ...made } : null;
      const eff = { ...effortSafe(a), practice: practiceSafe(a) }; // sebab-akibat effort; pelajaran-praktik "can do" levels (null before the first practice)
      if (fam) return send(res, 200, { citizen: { ...withSolana(publicCitizen(a), a), ...fam, ...eff, mood: moodView(a), bonds: bondsView(S, a), pokes: a.pokes?.day === S.day ? a.pokes.n : 0, school: schoolView(a), now: nowCard(a.id), reflections: reflectionsView(a), ideas: ideasView(a), aspirations: cleanAspirationsOf(a.id) } });
      // one citizen: the full mood, the people they care about, and how often they were poked today
      // + school: interests, strongest fields, today's field, talent badges (gifted), skills and the last lessons
      return send(res, 200, { citizen: { ...withSolana(publicCitizen(a), a), ...eff, mood: moodView(a), bonds: bondsView(S, a), pokes: a.pokes?.day === S.day ? a.pokes.n : 0, school: schoolView(a), now: nowCard(a.id), reflections: reflectionsView(a), ideas: ideasView(a), aspirations: cleanAspirationsOf(a.id) } });
    }
    if (req.method === 'GET' && p === '/api/whereabouts') return handleWhereabouts(req, res);
    if (req.method === 'GET' && p === '/api/jobs') return send(res, 200, jobsView());
    // free policies: ?status=active|proposed|done (none: all), ?n= 1..100 (default 50), newest first
    if (req.method === 'GET' && p === '/api/policies') {
      if (archiveLimited(req, res)) return;
      const u = new URL(req.url, 'http://x'); const st = u.searchParams.get('status'), nq = u.searchParams.get('n');
      if (st != null && st !== '' && !['active', 'proposed', 'done'].includes(st)) return send(res, 400, { error: 'status: active, proposed or done' });
      const n = nq == null || nq === '' ? 50 : /^\d{1,3}$/.test(nq) ? Number(nq) : NaN;
      if (!(n >= 1 && n <= 100)) return send(res, 400, { error: 'n: 1 to 100' });
      return send(res, 200, policyList(S, st || null, n).map(cleanPolicy));
    }
    // the people's aspirations: ?scope=city|nation, ?city=<id>, ?status=open|review|adopted|declined|expired, ?page=1..100
    if (req.method === 'GET' && p === '/api/aspirations') {
      if (archiveLimited(req, res)) return;
      const u = new URL(req.url, 'http://x'); const q = Object.fromEntries(['scope', 'city', 'status', 'page'].map(k => [k, u.searchParams.get(k) || null]));
      if (q.scope && !['city', 'nation'].includes(q.scope)) return send(res, 400, { error: 'scope: city or nation' });
      if (q.city && !CITIES.some(c => c.id === q.city)) return send(res, 400, { error: 'city: one of ' + CITIES.map(c => c.id).join(', ') });
      if (q.status && !['open', 'review', 'adopted', 'declined', 'expired'].includes(q.status)) return send(res, 400, { error: 'status: open, review, adopted, declined or expired' });
      if (q.page && !(/^\d{1,3}$/.test(q.page) && Number(q.page) >= 1 && Number(q.page) <= 100)) return send(res, 400, { error: 'page: 1 to 100' });
      const v = aspirationList(S, { ...q, page: Number(q.page) || 1 });
      return send(res, 200, { ...v, topics: ASPIRATION_TOPICS, aspirations: v.aspirations.map(cleanAspiration) });
    }
    // the daily fixed exam: { latest, history (up to 120 days), status, questions, running }
    if (req.method === 'GET' && p === '/api/practice') {
      if (archiveLimited(req, res)) return;
      const v = practiceFull();
      return send(res, 200, v ? { practice: v } : { practice: null });
    }
    if (req.method === 'GET' && p === '/api/bench') {
      if (archiveLimited(req, res)) return;
      // (pelajaran-praktik P6) the weekly practice exam's progress in numbers; its results are school.practice.bench
      return send(res, 200, { ...benchView(S), practice: practiceBenchStatus(S), trades: tradeBenchStatus(S) });
    }
    if (req.method === 'GET' && p === '/api/news') {
      const nq = new URL(req.url, 'http://x').searchParams.get('n');
      const n = nq == null || nq === '' ? 20 : /^\d{1,2}$/.test(nq) ? Number(nq) : NaN;
      if (!(n >= 1 && n <= 50)) return send(res, 400, { error: 'n: 1 to 50' });
      return send(res, 200, newsItems(n));
    }
    const plm = req.method === 'GET' && p.match(/^\/api\/place\/([^/]{1,40})$/);
    if (plm) return handlePlace(req, res, plm[1]);
    const pm = req.method === 'POST' && p.match(/^\/api\/poke\/([a-z0-9-]{1,40})$/);
    if (pm) return await handlePoke(req, res, pm[1]);
    if (req.method === 'GET' && p === '/api/census') return send(res, 200, { foundedAt: S.foundedAt, dayMs: CFG.dayMs, hours: S.census || [], stepErrors: S.counters.stepErrors || 0, lastStepError: S.counters.lastStepError || null });
    if (req.method === 'POST' && p === '/api/say') return await handleSay(req, res);
    // the old anonymous immigration is retired (owner, 27 Dec): the only way in is POST /api/v1/agents/register
    if (p === '/api/immigrate') return send(res, 410, { error: 'use POST /api/v1/agents/register' });

    if (req.method === 'GET' && p === '/api/ledger') {
      if (archiveLimited(req, res)) return;
      const u = new URL(req.url, 'http://x');
      const after = Math.max(0, Math.floor(Number(u.searchParams.get('after'))) || 0);
      // ?kind=brain_ladder: read-only filter by entry kind; the chain is untouched (verify still walks every entry)
      const kind = u.searchParams.get('kind');
      if (kind != null && !/^[a-z][a-z0-9_]{0,39}$/.test(kind)) return send(res, 400, { error: 'kind: lowercase letters, digits and _ only' });
      return send(res, 200, { head: store.head(), kind: kind || null, entries: store.page(after, Number(u.searchParams.get('limit')) || 100, kind || null) });
    }
    if (req.method === 'GET' && p === '/api/decisions') {
      if (archiveLimited(req, res)) return;
      // the whole decision log (read-only): ?type=election&agent=<id>&after=<id>&limit=1..500, oldest first.
      // Same records as /api/state.decisions and the live #decisions feed, only without the 120-entry window.
      const u = new URL(req.url, 'http://x');
      const type = u.searchParams.get('type'), agent = u.searchParams.get('agent');
      if (type != null && !/^[a-z][a-z0-9_]{0,29}$/.test(type)) return send(res, 400, { error: 'type: lowercase letters, digits and _ only' });
      if (agent != null && !/^[A-Za-z0-9_-]{1,64}$/.test(agent)) return send(res, 400, { error: 'agent: an agent id' });
      const after = Math.max(0, Math.floor(Number(u.searchParams.get('after'))) || 0);
      const limit = Math.min(500, Math.max(1, Math.floor(Number(u.searchParams.get('limit'))) || 100));
      const entries = store.decisionsPage
        ? store.decisionsPage({ after, limit, type, agent })
        : S.decisions.filter(d => d.id > after && (!type || d.type === type) && (!agent || d.agentId === agent)).slice(0, limit);
      return send(res, 200, { total: store.decisionCount() || S.decisions.length, archived: !!store.decisionsPage, type, agent, entries });
    }
    if (req.method === 'GET' && p === '/api/elections') {
      return send(res, 200, { elections: (S.elections?.list || []).slice(-30).map(e => publicElection(S, e)) });
    }
    const em = req.method === 'GET' && p.match(/^\/api\/elections\/(\d{1,6})$/);
    if (em) {
      // a recount read can be several MB: counted with the other archive reads (Security #1327)
      if (archiveLimited(req, res)) return;
      const id = Number(em[1]);
      const e = (S.elections?.list || []).find(x => x.id === id);
      if (!e) {
        // an election that has left the state's list (the newest 60 are kept): its anonymised ballots stay in the
        // archive table and its result on the ledger, so it can still be recounted (#1298)
        const c = cachedBallots(id);
        if (!c) return send(res, 404, { error: 'no such election' });
        res.setHeader('x-cache', c.cached && c.body ? 'hit' : 'miss');
        if (c.cached && c.body) return send(res, 200, c.body);
        const rec = c.rec;
        const led = store.ledgerFind?.('election_result', { election: id });
        const d = led?.data || {};
        const body = JSON.stringify({ election: { id, archived: true, office: d.office ?? null, city: d.city ?? null, kind: d.kind ?? null, winners: d.winners ?? null, outcome: d.outcome ?? null,
          digest: rec.digest || d.digest || null, ballots: Array.isArray(rec.ballots) ? rec.ballots.length : 0, metrics: d.metrics ?? null, ledgerSeq: led?.seq ?? null, day: led?.day ?? null },
          anonymisedBallots: rec.ballots });
        const slot = ballotCache.get(id); if (slot) slot.body = body; // the answer for a gone election never changes
        return send(res, 200, body);
      }
      // anonymised ballots (sorted, no voter ids) so anyone can recount; never the secret ballot box
      let ballots = e.result?.anonymisedBallots || null;
      if (!ballots) { const c = cachedBallots(e.id); if (c) { res.setHeader('x-cache', c.cached ? 'hit' : 'miss'); ballots = c.rec.ballots; } }
      return send(res, 200, { election: publicElection(S, e), anonymisedBallots: ballots });
    }
    if (req.method === 'GET' && p === '/api/ledger/verify') {
      if (!verifyCache || Date.now() - verifyCache.at > 10000) verifyCache = { at: Date.now(), result: store.verify() };
      return send(res, 200, { store: store.kind, ...verifyCache.result, checkedAt: verifyCache.at });
    }
    if (await registry.handle(req, res, p)) return;

    // the school's distillation set as JSONL, for fine-tuning the local model (?after=<id>&limit=1..5000, oldest first;
    // the next page starts after the last id). Admin only: it is training data, not a public record.
    if (req.method === 'GET' && p === '/api/admin/train/export') {
      if (!isAdmin(req)) return send(res, 401, { error: 'admin only' });
      const u = new URL(req.url, 'http://x');
      // ?domain=math: one field of study only (the training set for that field's LoRA)
      const dq = u.searchParams.get('domain'); const domain = dq == null ? null : cleanDomain(dq);
      if (dq != null && !domain) return send(res, 400, { error: 'domain: lowercase letters, digits and _ only' });
      const rows = store.trainPage(Math.max(0, Math.floor(Number(u.searchParams.get('after'))) || 0), Number(u.searchParams.get('limit')) || 1000, domain);
      res.setHeader('x-train-total', String(store.trainCount()));
      if (rows.length) res.setHeader('x-train-last-id', String(rows.at(-1).id));
      return send(res, 200, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'application/x-ndjson; charset=utf-8');
    }
    if (req.method === 'POST' && p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return send(res, 401, { error: 'admin only' });
      const body = await readBody(req);
      if (p === '/api/admin/pause') {
        S.paused = !!body.paused; dirty = true;
        logActivity('state', S.paused ? 'Nation paused' : 'Nation resumed');
        emitState(true); return send(res, 200, { paused: S.paused });
      }
      // the border for outside agents (owner, 27 Dec): open or close registration at runtime (S.border.open)
      if (p === '/api/admin/border') {
        if (typeof body.open !== 'boolean') return send(res, 400, { error: 'send {"open": true} or {"open": false}' });
        // the admin's word ends a surge pause either way (reopened now, or kept shut until the admin opens it)
        const wasSurge = !!S.border?.surgeUntil;
        S.border ||= { open: true, banned: [] }; S.border.open = body.open; delete S.border.surgeUntil; surgeArrivals.length = 0; dirty = true;
        ctx.record('border_switched', 'admin', { open: body.open, ...(wasSurge ? { endedSurge: true } : {}) });
        logActivity('state', `The border for outside agents is now ${body.open ? 'open' : 'closed'}`);
        return send(res, 200, { outside: outsideView() });
      }
      // remove an outside agent (origin 'registered' only), optionally banning the address it registered from; the
      // registry does the removal (src/registry.mjs removeById) and the ledger entry names the agent, never its address
      if (p === '/api/admin/agents/remove') {
        const id = typeof body.id === 'string' ? body.id : '';
        const a = /^[a-z0-9-]{1,40}$/.test(id) ? citizenById(S, id) : null;
        if (!a) return send(res, 404, { error: 'no such citizen' });
        if (a.origin !== 'registered') return send(res, 400, { error: 'only an outside agent (origin registered) can be removed' });
        if (typeof registry.removeById !== 'function') return send(res, 501, { error: 'removal is not available yet' });
        const ban = body.ban === true;
        const r = await registry.removeById(id, { ban });
        if (r === false || r?.ok === false) return send(res, 409, { error: r?.error || 'could not remove that agent' });
        ctx.record('agent_removed', 'admin', { id, ban });
        logActivity('immigration', `An outside agent was removed by the founders${ban ? ' and its address banned' : ''}`);
        dirty = true; flush(true);
        return send(res, 200, { removed: id, banned: ban, outside: outsideView() });
      }
      if (p === '/api/admin/tick') {
        S.tickSec = clamp(Number(body.seconds) || CFG.tick, 1, 120); schedule(); dirty = true;
        return send(res, 200, { tickSec: S.tickSec });
      }
      if (p === '/api/admin/drill/impeachment') {
        if (!S.seats.president?.length) return send(res, 409, { error: 'no President in office' });
        if (S.court?.impeachment) return send(res, 409, { error: 'an impeachment is already running' });
        await founderDrillImpeachment(ctx, cleanText(body.grounds, 200) || 'no grounds given');
        return send(res, 200, { ok: true, note: 'Motion opened. The Council votes on the record; without grounds it should fail.' });
      }
      if (p === '/api/admin/refound') {
        if (body.confirm !== 'REFOUND') return send(res, 400, { error: 'send {"confirm":"REFOUND"}: the nation restarts at day 1; the old database is kept as a backup file' });
        // let a running step finish first, so nothing from the old republic lands in the new ledger
        clearInterval(timer);
        for (let i = 0; busy && i < 600; i++) await new Promise(r => setTimeout(r, 200));
        if (busy) { schedule(); return send(res, 409, { error: 'a step is still running; try again in a minute' }); }
        dirty = false; store.close(); lastStepAt = 0;
        const stamp = Date.now(); const moved = [];
        for (const f of ['country.db', 'country.db-wal', 'country.db-shm', 'state.json']) {
          const src = path.join(CFG.dataDir, f);
          if (fs.existsSync(src)) { fs.renameSync(src, `${src}.bak-${stamp}`); moved.push(f); }
        }
        store = openStore(CFG.dataDir);
        S = freshState(); ctx.pendingGuest = null; schedule();
        ctx.record('genesis', 'founders', { nation: NATION, refounded: true, backup: stamp, citizens: S.citizens.length });
        applyAmendments(ctx); dirty = true; flush(true);
        logActivity('state', 'Nation re-founded at day 1'); emit('reset', {});
        return send(res, 200, { ok: true, day: S.day, backup: moved.map(f => `${f}.bak-${stamp}`) });
      }
      if (p === '/api/admin/reset') {
        S = freshState(); dirty = true; schedule(); ctx.pendingGuest = null;
        applyAmendments(ctx); ctx.record('refounded', 'founders', { reason: 'admin reset' });
        logActivity('state', 'Nation re-founded'); emit('reset', {}); return send(res, 200, { ok: true });
      }
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', 'text/plain');
    return serveStatic(req, res, p);
  } catch (e) {
    return send(res, e.code === 413 ? 413 : e.code === 400 ? 400 : 500, { error: e.code ? e.message : 'server error' });
  }
});

// (an empty ledger: its last seq is 0; no COUNT(*) over a big ledger at boot, rilis-tanpa-error R2)
if (!(store.lastSeq ? store.lastSeq() : store.head().count)) ctx.record('genesis', 'founders', { nation: NATION, constitutionVersion: S.constitutionVersion, citizens: S.citizens.length, offices: Object.fromEntries(Object.entries(S.seats).map(([r, ids]) => [r, ids])) });
applyAmendments(ctx);
// children (bayi-ai F7): a birth is money, child, ledger, flush, all in one synchronous step; a crash between the ledger
// entry and the save leaves a child_born entry whose child is nowhere. Each such entry is rebuilt here by the People
// box's restoreChildFromLedger(ctx, data) (src/daily.ts, when it exists; it takes the grant from the entry), once:
// a child already a child, a citizen or departed is skipped. A child_promoted entry whose child is still a child is
// replayed (the move's save was cut). Saved at once when anything changed.
// The same for the family package (nikah-selingkuh, adopsi): an adoption made official (`adoption`) or a wedding
// (`marriage`) whose save was cut is replayed by the People box's restoreAdoptionFromLedger / restoreMarriageFromLedger
// (ctx, data), idempotent: skipped when the state already shows it (or a later `divorce` ended the marriage).
// Only entries of THIS republic count: after its last `genesis` or `refounded` entry, and not dated after today
// (Security run 1604).
recoverChildren();
function recoverChildren() {
  let changed = 0;
  const since = republicSince();
  const each = (kind, fn) => { for (let after = since; ;) { const page = store.page(after, 500, kind) || []; for (const e of page) if (Number(e?.data?.day ?? 0) <= S.day) fn(e); if (page.length < 500) break; after = page.at(-1).seq; } };
  const hook = name => (typeof dailyMod[name] === 'function' ? dailyMod[name] : null);
  const replay = (label, fn, data) => { try { if (fn(ctx, data)) { changed++; return true; } } catch (err) { console.error(`[family] could not restore a ${label}: ${String(err?.message || err).slice(0, 120)}`); } return false; };
  try {
    const restore = hook('restoreChildFromLedger');
    let missing = 0;
    each('child_born', e => {
      const id = e?.data?.child;
      if (!CHILD_ID_RE.test(String(id || '')) || personById(S, id) || (S.departedIds || []).includes(id)) return;
      if (!restore || !replay('child', restore, e.data)) missing++;
    });
    if (missing) console.error(`[children] ${missing} child_born entr${missing === 1 ? 'y has' : 'ies have'} no child and could not be restored${restore ? '' : ' (no restoreChildFromLedger in src/daily.ts yet)'}`);
    // (Rakyat run 1811) a child's later first name (child_renamed, in ledger order) over a child just rebuilt with its
    // birth name or a name the save lost; a child already a citizen too (the hook looks it up with personById)
    const rename = hook('restoreRenameFromLedger'); if (rename) each('child_renamed', e => { replay('child name', rename, e.data); });
    each('child_promoted', e => { const id = e?.data?.child; if (id && childById(S, id)) { promoteChild(id); changed++; } });
    // adoptions: { child, parents: [a, b], day, grant }
    const adopt = hook('restoreAdoptionFromLedger'); let adoptMissing = 0;
    each('adoption', e => {
      const d = e?.data || {}; const p = personById(S, d.child);
      if (!p || (p.adopt && p.adopt.day === d.day && p.adopt.stage !== 'trial')) return; // gone, or already official/left
      // already family of both parents for ever (the adoption was saved, then the student left): nothing to replay
      const both = Array.isArray(d.parents) && d.parents.length === 2 && d.parents.every(x => Array.isArray(p.familyEver) && p.familyEver.includes(x));
      if (both) return;
      if (!adopt || !replay('adoption', adopt, d)) adoptMissing++;
    });
    // weddings: { a, b, day, fee } (ids sorted); a later `divorce` { a, b, day } of the same two ends it
    const divorced = new Map(); each('divorce', e => { const k = [e?.data?.a, e?.data?.b].sort().join('|'); divorced.set(k, Math.max(divorced.get(k) || 0, e.seq)); });
    const marry = hook('restoreMarriageFromLedger'); let marryMissing = 0;
    each('marriage', e => {
      const d = e?.data || {}; const A = personById(S, d.a), B = personById(S, d.b);
      if (!A || !B || (divorced.get([d.a, d.b].sort().join('|')) || 0) > e.seq) return;
      if (A.romance?.married?.to === B.id && B.romance?.married?.to === A.id) return;
      if (!marry || !replay('marriage', marry, d)) marryMissing++;
    });
    if (adoptMissing || marryMissing) console.error(`[family] ${adoptMissing} adoption and ${marryMissing} marriage entr${adoptMissing + marryMissing === 1 ? 'y is' : 'ies are'} not in the state and could not be restored${adopt && marry ? '' : ' (no restore hook in src/daily.ts yet)'}`);
  } catch (e) { console.error('[children] recovery failed:', e?.message || e); }
  if (changed) { console.log(`[children] ${changed} child(ren) or family entr${changed === 1 ? 'y' : 'ies'} restored or moved at boot`); dirty = true; flush(true); }
}
// citizens not in the wallet book get their spare numbers (none twice, also after a crash), saved at once
{ const r = walletPass(); if (r?.count) { console.log(`[wallets] ${r.count} spare wallet number(s) given (${r.from}-${r.to}), ${r.left} left`); flush(true); } }
// one-off (17 Nov): policy grades written with a NaN baseline become "not measured" (src/policies.ts, ledger policy_regraded)
{ try { const n = repairPolicyGrades(ctx); if (n) { logActivity('state', `Correction: ${n} policy grade(s) without a baseline are now "not measured"`); dirty = true; } } catch (e) { logActivity('state', `policies: ${String(e?.message || e).slice(0, 80)}`); } }
{ const n = voidEmptyMandates(ctx); if (n) logActivity('state', `Correction: ${n} seat(s) without a valid mandate vacated; new elections follow`); }
// founders keep the model family written in src/citizens.mjs (updated when the catalog changes)
for (const f of FOUNDERS) { const a = S.citizens.find(x => x.id === f.id && !x.brain); if (a && a.model !== f.model) a.model = f.model; }
// Amendment 5: the republic grows to POPULATION citizens, born with it (they vote from the founding)
for (const a of S.citizens) if (!a.city) a.city = assignCity(S);
if (S.citizens.length < CFG.population && (S.constitutionVersion || 1) >= 6) {
  const before = S.citizens.length;
  const born = growPopulation(S, CFG.population, { cities: CITIES, seed: `country-ai|${S.seedAt ?? S.foundedAt}`, day: S.day });
  const grant = born.length * 100; S.treasury = Math.round(S.treasury + grant); // a founding grant of 100 CAI per new citizen
  const digest = crypto.createHash('sha256').update(born.map(a => a.id).join(',')).digest('hex');
  ctx.record('population', 'founders', { from: before, to: S.citizens.length, born: born.length, grant, idsDigest: digest, underworld: born.filter(a => a.faction === 'underworld').length });
  logActivity('state', `The republic grows from ${before} to ${S.citizens.length} citizens in ${CITIES.length} cities (founding grant ${grant} CAI)`);
  say('streets', 'state', `Amendment 5 in force: ${born.length} new citizens are born with the republic. ${S.citizens.length} citizens now live in ${CITIES.length} cities.`, { kind: 'law' });
  dirty = true;
}
// founders added in later versions arrive in an existing republic as new citizens
for (const f of FOUNDERS) if (!S.citizens.some(a => a.id === f.id)) {
  const a = makeCitizen(f); a.joinedDay = S.day; S.citizens.push(a);
  say('streets', a.id, `Just arrived as one of the second generation of founders. ${a.bio}`, { kind: 'arrival' });
  ctx.record('citizenship', a.id, { name: a.name, founder: true });
}

bootMark('recovery');
// the "updating" page hands the port over without a moment where nobody answers (src/starting.mjs)
listenWhenReady(server, CFG.port, () => {
  const fmt = ms => `${(ms / 1000).toFixed(1)} s`;
  console.log(`[boot] ${BOOT.parts.map(([n, ms]) => `${n} ${fmt(ms)}`).join(', ')}, ready ${fmt(performance.now())}`);
  // the citizens' part in detail (30 Dec: 19.1 s of 20.5 s on Railway): where the time goes, numbers only
  const d = BOOT.detail;
  if (d && Number.isFinite(d.rows)) {
    const from = d.source === 'copy' ? `from the boot copy (${Math.round(d.copyMb)} MB: copy ${fmt(d.copyMs)}, check ${fmt(d.verifyMs)})`
      : `from the volume${d.why ? ` (${d.why})` : ''}${d.copyMs > 0 ? `, after a copy of ${fmt(d.copyMs)} that was not used` : ''}`;
    console.log(`[boot] citizens: ${d.rows} rows ${d.mb.toFixed(1)} MB ${from}; hot rows ${fmt(d.hotReadMs)}, read ${fmt(d.readMs)}, parse ${fmt(d.parseMs)}, fingerprint ${fmt(d.hashMs)}, merge hot ${fmt(d.hotMs)}, sort ${fmt(d.sortMs)}, children ${fmt(d.kidsMs)}`);
  }
  console.log(`node ${process.version} store=${store.kind} ledger=${store.lastSeq?.() ?? store.head().count}`);
  console.log(`${NATION} on http://localhost:${CFG.port}  engine=${llm.label}  tick=${S.tickSec}s  day=${CFG.dayMs / 1000}s  institutions=${INSTITUTIONS.map(i => i.id).join(',')}`);
});
schedule();
