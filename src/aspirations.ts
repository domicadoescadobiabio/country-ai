// The people's aspirations (owner, 16 Nov): "a citizen's idea does not have to reach the Council; as in the real world,
// when many people voice the same opinion, the Council takes it up and studies it". A citizen voices an OPINION in their
// own words (from their own local brain, the People box asks), or supports one already open. Only when enough citizens
// back the same opinion (ASPIRATION_CITY_MIN / ASPIRATION_NATION_MIN) does it go to review: a city's to its Mayor, the
// nation's to the Council. The reviewer adopts it (writes a policy of their own that answers it: proposePolicy with
// origin 'citizen', ideaFrom = its author, aspirationId) or declines it, with a public reason. No text of a model is
// ever executed: an aspiration is only words (cleaned, border-checked, shown to others inside << >> as data).
//
//   aspiration = { id 'asp-N', topic (TOPICS), scope 'city'|'nation', city, text <= 160, author, supporters [ids],
//                  cities [city ids of the supporters], day, status 'open'|'review'|'adopted'|'declined'|'expired',
//                  thresholdDay, reviewDue, takenBy, response { by, day, decision, reason, policyId } }
// Limits: one new aspiration per citizen every 3 republic days, 3 supports per citizen a day; an open one with too few
// supporters expires after ASPIRATION_TTL_DAYS; at most ASPIRATION_REVIEWS_PER_DAY reviews a day (the rest wait, oldest
// first); each aspiration is reviewed once. Ledger: aspiration_new, aspiration_threshold, aspiration_decided (+ _expired).
import { cleanText } from './util.ts';
import { borderCheck } from './military.ts';
import { CITIES } from './cities.ts';
import { ROLES, inTraining } from './roles.mjs'; // (from the leaf: no import cycle)
import { isChild } from './util.ts';
import { feel } from './feelings.ts';
import { humanReason } from './policies.ts';
import type { Ctx, State, Citizen } from './types.ts';

// (module-level code uses no imported binding: see the import-cycle note in src/policies.ts)
const envNum = (k: string, d: number, lo: number, hi: number) => { const v = Number(process.env[k]); return process.env[k] != null && process.env[k] !== '' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
export const TOPICS = ['economy', 'jobs', 'wages', 'tax', 'school', 'health', 'safety', 'housing', 'environment', 'culture', 'transport', 'government'];
export const ASPIRATION_LIMITS = {
  // 1% of the city's citizens, at least 20 (owner, 19 Nov: 2% asked 40 of a city of 2,000, far from the pace of support)
  cityPct: envNum('ASPIRATION_CITY_MIN', 1, 0.1, 50) / 100, cityMin: 20,
  nationPct: envNum('ASPIRATION_NATION_MIN', 1, 0.1, 50) / 100, nationMin: 50, nationCities: 2, // 1% of all, at least 50, from 2 cities
  ttlDays: Math.round(envNum('ASPIRATION_TTL_DAYS', 7, 1, 60)), reviewsPerDay: Math.round(envNum('ASPIRATION_REVIEWS_PER_DAY', 6, 1, 100)),
  newEveryDays: 3, supportsPerDay: 3, keep: 300, textMax: 160,
  // kreatif K6: no aspiration waits for review longer than this; past it, the offline rules answer it, so many a day
  reviewWaitDays: 3, overduePerDay: 40,
};
const DONE = ['adopted', 'declined', 'expired', 'answered'];

export function A(S: State) {
  const s = ((S as any).aspirations ||= {});
  s.list ||= []; s.seq ||= 0; s.reviews ||= { day: -1, n: 0 };
  s.stats ||= { voiced: 0, merged: 0, supports: 0, reached: 0, adopted: 0, declined: 0, expired: 0 };
  return s;
}
const cityOk = (id: unknown) => typeof id === 'string' && CITIES.some(c => c.id === id);
const who = (S: State, id: string) => (S.citizens || []).find((a: Citizen) => a.id === id) || null;
const find = (S: State, id: string) => A(S).list.find((x: any) => x.id === id) || null;
// a citizen's own counters (on the citizen: no growing table in the state)
function voiceOf(a: any, day: number) {
  a.voice ||= { lastNew: -999, day: -1, supports: 0 };
  if (a.voice.day !== day) { a.voice.day = day; a.voice.supports = 0; }
  return a.voice;
}

// Who may voice or back an aspiration (owner, 29 Dec: like the vote and the petition, from the day of graduation): a
// free citizen who is not still in training (a newborn at the university), and never a child. Supports given before
// the rule stay.
export const mayVoice = (a: any) => !!a && a.status === 'free' && !inTraining(a) && !isChild(a);
// how many supporters an aspiration needs: a city's share of the citizens who may back it, or the nation's (and from 2
// cities); those still in training do not raise the bar they cannot help to reach (as the petition, Art. 20)
const counts = (a: Citizen) => !inTraining(a) && !isChild(a);
export function threshold(S: State, x: { scope: string; city?: string | null }) {
  if (x.scope === 'city') { const n = (S.citizens || []).filter((a: Citizen) => a.city === x.city && counts(a)).length; return Math.max(ASPIRATION_LIMITS.cityMin, Math.ceil(n * ASPIRATION_LIMITS.cityPct)); }
  return Math.max(ASPIRATION_LIMITS.nationMin, Math.ceil((S.citizens || []).filter(counts).length * ASPIRATION_LIMITS.nationPct));
}
const reached = (S: State, x: any) => x.supporters.length >= threshold(S, x) && (x.scope === 'city' || x.cities.length >= ASPIRATION_LIMITS.nationCities);

// "the same opinion": the same topic, scope and city, and mostly the same words (simple and visible: no model judges it)
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'are', 'our', 'more', 'less', 'should', 'please', 'want', 'need', 'have', 'from', 'into', 'about', 'all', 'yang', 'dan', 'untuk', 'harus', 'lebih', 'kami', 'kita']);
export const words = (t: string) => new Set(String(t || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w)));
export function similar(a: string, b: string) {
  const x = words(a), y = words(b); if (!x.size || !y.size) return false;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size) >= 0.6 || both / new Set([...x, ...y]).size >= 0.5;
}

// ---------------------------------------------------------------- a citizen's own choice (the People box calls these)
// voice an opinion: { id, merged: false } (a new aspiration), { id, merged: true } (the same opinion was open: it became
// a support), or { error }
export function voiceAspiration(ctx: Ctx, citizenId: string, v: { topic: string; scope: string; text: string; name?: string; noticed?: string }) {
  const { S } = ctx; const s = A(S); const a: any = who(S, citizenId);
  if (!a || a.status !== 'free') return { error: 'only a free citizen voices an aspiration' };
  if (!mayVoice(a)) return { error: 'a citizen still in training voices aspirations from the day they graduate' };
  const topic = TOPICS.includes(v?.topic) ? v.topic : null; if (!topic) return { error: `topic: one of ${TOPICS.join(', ')}` };
  const scope = v?.scope === 'city' || v?.scope === 'nation' ? v.scope : null; if (!scope) return { error: 'scope: city or nation' };
  const city = scope === 'city' ? a.city : null; if (scope === 'city' && !cityOk(city)) return { error: 'the citizen has no city' };
  const text = cleanText(v?.text, ASPIRATION_LIMITS.textMax);
  if (text.length < 8) return { error: 'text: 8 to 160 characters' };
  if (borderCheck({ text }, 2)) return { error: 'text: refused by the border rules' };
  const me = voiceOf(a, S.day);
  if (S.day - me.lastNew < ASPIRATION_LIMITS.newEveryDays) return { error: `one new aspiration every ${ASPIRATION_LIMITS.newEveryDays} days` };
  const same = s.list.find((x: any) => x.status === 'open' && x.topic === topic && x.scope === scope && (x.city || null) === city && similar(x.text, text));
  me.lastNew = S.day;
  if (same) {
    if (!same.supporters.includes(a.id)) { addSupporter(S, same, a); s.stats.merged++; check(ctx, same); }
    return { id: same.id, merged: true };
  }
  // the idea's own name and what its author noticed (kreatif K1/K4, Government #1900): kept for the reviewer (as data in
  // << >>), cleaned and border-checked like the text; anything refused is simply left out (the text still stands)
  const opt = (t: unknown, max: number) => { const c = cleanText(t, max); return c.length >= 3 && !borderCheck({ text: c }, 2) ? c : null; };
  const ideaName = opt(v?.name, 40), noticed = opt(v?.noticed, 140);
  const x: any = { id: `asp-${++s.seq}`, topic, scope, city, text, author: a.id, supporters: [], cities: [], day: S.day, status: 'open', thresholdDay: null, reviewDue: null, takenBy: null, response: null,
    ...(ideaName ? { name: ideaName } : {}), ...(noticed ? { noticed } : {}) };
  addSupporter(S, x, a);
  s.list.push(x); if (s.list.length > ASPIRATION_LIMITS.keep) { const drop = s.list.findIndex((y: any) => DONE.includes(y.status)); s.list.splice(drop >= 0 ? drop : 0, 1); }
  s.stats.voiced++;
  ctx.record?.('aspiration_new', a.id, { id: x.id, topic, scope, city, text });
  check(ctx, x);
  return { id: x.id, merged: false };
}
function addSupporter(S: State, x: any, a: any) {
  x.supporters.push(a.id);
  if (a.city && !x.cities.includes(a.city)) x.cities.push(a.city);
}
// support an open aspiration (a city's only from its own citizens); at most 3 a day
export function supportAspiration(ctx: Ctx, citizenId: string, id: string) {
  const { S } = ctx; const s = A(S); const a: any = who(S, citizenId); const x: any = find(S, id);
  if (!a || a.status !== 'free') return { error: 'only a free citizen supports an aspiration' };
  if (!mayVoice(a)) return { error: 'a citizen still in training supports aspirations from the day they graduate' };
  if (!x || x.status !== 'open') return { error: 'not an open aspiration' };
  if (x.scope === 'city' && x.city !== a.city) return { error: 'a city\'s aspiration is supported by its own citizens' };
  if (x.supporters.includes(a.id)) return { error: 'already a supporter' };
  const me = voiceOf(a, S.day);
  if (me.supports >= ASPIRATION_LIMITS.supportsPerDay) return { error: `at most ${ASPIRATION_LIMITS.supportsPerDay} supports a day` };
  me.supports++; addSupporter(S, x, a); s.stats.supports++;
  check(ctx, x);
  return { ok: true, supporters: x.supporters.length, need: threshold(S, x) };
}
// enough people: to review (announced in #cityhall or #parliament, and on the ledger)
// ---------------------------------------------------------------- already being done (kreatif K6)
// What a topic asks for, in the policies' terms: an active policy of one of these levers (a project of these kinds) in
// the aspiration's city, or the nation's, already does it. Then the aspiration is ANSWERED at once ("already being done:
// pol-N, day A to B"), never declined as a duplicate and never using a review place.
const TOPIC_LEVERS: Record<string, { levers: string[]; kinds?: string[] }> = {
  jobs: { levers: ['hire'] }, wages: { levers: ['wage'] }, tax: { levers: ['tax_delta'] }, economy: { levers: ['grant', 'tax_delta'] },
  school: { levers: ['school_focus'] }, housing: { levers: ['project'], kinds: ['housing'] }, transport: { levers: ['project'], kinds: ['transit'] },
  health: { levers: ['project'], kinds: ['clinic'] }, environment: { levers: ['project'], kinds: ['park'] }, culture: { levers: ['project'], kinds: ['community'] },
};
// What an aspiration's words ask for, read plainly (no model): the direction (up: more, raise, build...; down: less,
// lower, cut, stop...; also a signed number +5 / -5), the groups it names (poor, unemployed, students, a job, everyone)
// and the kinds of place (clinic, park...). Anything unclear (no direction, both, a negation, two groups or two kinds)
// is null: the aspiration then goes to an official's review, never answered or decided by a rule (Security #1710)
const UP_W = new Set(['more', 'raise', 'raised', 'raising', 'increase', 'increased', 'higher', 'boost', 'add', 'extra', 'expand', 'extend', 'build', 'open', 'new', 'hire', 'hiring', 'fund', 'grow', 'bigger', 'naikkan', 'tambah', 'tambahkan', 'bangun', 'buka']);
const DOWN_W = new Set(['less', 'lower', 'lowered', 'cut', 'cuts', 'cutting', 'reduce', 'reduced', 'decrease', 'fewer', 'stop', 'end', 'ban', 'close', 'remove', 'scrap', 'drop', 'freeze', 'turunkan', 'kurangi', 'hapus', 'tutup']);
const NOT_W = new Set(['no', 'not', 'dont', 'don', 'never', 'without', 'nor', 'jangan', 'tidak', 'bukan', 'tanpa']);
const GROUP_W: Record<string, string[]> = { poor: ['poor', 'poorest', 'poverty', 'miskin'], unemployed: ['unemployed', 'jobless', 'pengangguran'], students: ['student', 'students', 'pelajar', 'mahasiswa'], all: ['everyone', 'everybody'] };
const KIND_W: Record<string, string[]> = { housing: ['housing', 'house', 'houses', 'home', 'homes', 'apartment', 'apartments', 'flats', 'rumah'], transit: ['transit', 'bus', 'buses', 'train', 'trains', 'tram', 'metro', 'bis'],
  clinic: ['clinic', 'clinics', 'hospital', 'hospitals', 'doctor', 'doctors', 'klinik'], park: ['park', 'parks', 'garden', 'gardens', 'trees', 'taman'], community: ['community', 'hall', 'gathering'],
  repair: ['repair', 'repairs', 'road', 'roads', 'jalan'], market: ['market', 'markets', 'pasar'] };
const tokens = (t: string) => String(t || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9+\-\s]/g, ' ').split(/\s+/).filter(Boolean);
export function intentOf(text: string) {
  const w = tokens(text);
  let up = w.some(x => UP_W.has(x)), down = w.some(x => DOWN_W.has(x));
  if (/(^|\s)\+\s?\d/.test(String(text))) up = true;
  if (/(^|\s)[-−]\s?\d/.test(String(text))) down = true;
  const negated = w.some(x => NOT_W.has(x));
  const dir = negated || up === down ? null : up ? 'up' : 'down';
  const has = (list: string[]) => list.some(x => w.includes(x));
  const groups = Object.keys(GROUP_W).filter(g => has(GROUP_W[g]));
  const kinds = Object.keys(KIND_W).filter(k => has(KIND_W[k]));
  return { dir, groups, kinds, words: w };
}
// a policy's own direction: a tax cut is down, a raise of wages up; a grant, places, a field's weight, a place built: up
const policyDir = (p: any) => (p.lever === 'tax_delta' ? (p.params?.points < 0 ? 'down' : p.params?.points > 0 ? 'up' : null)
  : p.lever === 'wage' ? (p.params?.percent > 0 ? 'up' : p.params?.percent < 0 ? 'down' : null) : 'up');
const named = (w: string[], id: string) => { const parts = String(id || '').toLowerCase().split('_').filter(Boolean); return parts.length > 0 && parts.every(t => w.includes(t) || w.includes(`${t}s`)); };
// does the policy do exactly what the words ask: the same direction, the same group / job / field / kind
function sameThing(p: any, it: ReturnType<typeof intentOf>) {
  if (!it.dir || policyDir(p) !== it.dir) return false;
  const pr = p.params || {};
  if (p.lever === 'tax_delta' || p.lever === 'grant') {
    const g = String(pr.group || '');
    if (g === 'all') return it.groups.length === 0 || (it.groups.length === 1 && it.groups[0] === 'all');
    if (g.startsWith('job:')) return it.groups.length === 0 && named(it.words, g.slice(4));
    if (g.startsWith('city:')) return false; // a city named as a group: an official reads it
    return it.groups.length === 1 && it.groups[0] === g;
  }
  if (p.lever === 'wage' || p.lever === 'hire') return named(it.words, pr.job);
  if (p.lever === 'school_focus') return named(it.words, pr.field);
  if (p.lever === 'project') return it.kinds.length === 1 && it.kinds[0] === pr.kind;
  return false;
}
// Already being done (K6), but only when a policy in force does EXACTLY what the aspiration asks (Security #1710 a,
// #1927): the same direction, the same group / job / field / kind, and the same place (a city's aspiration and that
// city's policy; the nation's and a nation policy). Any doubt: null, and it goes to the official's review
export function askSame(ctx: Ctx, x: any): { policyId: string; reason: string } | null {
  const { S } = ctx; const want = TOPIC_LEVERS[x?.topic]; if (!want) return null;
  const it = intentOf(x?.text); if (!it.dir) return null;
  const list = ((S as any).policies?.list || []).filter((p: any) => p.status === 'active' && want.levers.includes(p.lever) && (!want.kinds || want.kinds.includes(p.params?.kind))
    && p.scope === x.scope && (x.scope === 'nation' || p.city === x.city) && sameThing(p, it));
  if (!list.length) return null;
  const p = list.sort((a: any, b: any) => (b.endsDay || 0) - (a.endsDay || 0))[0];
  return { policyId: p.id, reason: cleanText(`Already being done: ${p.id} "${p.title}", day ${p.enactedDay ?? '?'} to ${p.endsDay ?? '?'}.`, 300) };
}
// answered by the state: no review place, no "declined" lesson; its supporters feel a little better (they were heard)
function answer(ctx: Ctx, x: any, same: { policyId: string; reason: string }, by = 'state', via: string | null = null) {
  const { S } = ctx; const s = A(S);
  x.status = 'answered'; x.takenBy = null;
  x.response = { by, day: S.day, decision: 'answered', reason: same.reason, policyId: same.policyId, ...(via ? { via } : {}) };
  s.stats.answered = (s.stats.answered || 0) + 1;
  ctx.record?.('aspiration_answered', by, { id: x.id, policyId: same.policyId, supporters: x.supporters.length, ...(via ? { via } : {}) });
  for (const id of x.supporters.slice(0, 500)) { const a: any = who(S, id); if (a) { try { feelLift(S, a); } catch { /* the People box's feelings */ } } }
  ctx.say?.(x.scope === 'city' ? 'cityhall' : 'parliament', 'state', `Answered: the aspiration "${x.text}" (${x.supporters.length} supporters). ${same.reason}`, { kind: 'aspiration', aspirationId: x.id, decision: 'answered' });
}
// a small lift, at most once a republic day per citizen (src/feelings.ts feel; only called inside functions, so an
// import cycle cannot reach it before it exists)
function feelLift(S: State, a: any) {
  if (a.heardDay === S.day) return; a.heardDay = S.day;
  feel(S, a, 0.03, null, 'my city already does what I asked for');
}

function check(ctx: Ctx, x: any) {
  const { S } = ctx;
  if (x.status !== 'open' || !reached(S, x)) return;
  // already done by a policy in force: answered at once (K6)
  const same = askSame(ctx, x);
  if (same) { A(S).stats.reached++; x.thresholdDay = S.day; answer(ctx, x, same); return; }
  x.status = 'review'; x.thresholdDay = S.day; x.reviewDue = S.day + 1; A(S).stats.reached++;
  const where = x.scope === 'city' ? CITIES.find(c => c.id === x.city)?.name || x.city : 'the republic';
  ctx.record?.('aspiration_threshold', 'state', { id: x.id, topic: x.topic, scope: x.scope, city: x.city, supporters: x.supporters.length, cities: x.cities.length });
  ctx.say?.(x.scope === 'city' ? 'cityhall' : 'parliament', 'state', `${x.supporters.length} citizens of ${where} back the same aspiration on ${x.topic}: "${x.text}". It goes to ${x.scope === 'city' ? 'the Mayor' : 'the Council'} for review within a day.`, { kind: 'aspiration', aspirationId: x.id, city: x.city });
}

// ---------------------------------------------------------------- review (the Government box and the Mayors call these)
// aspirations waiting for review, oldest first: scope 'nation' for the Council, scope 'city' + city for that Mayor;
// only as many as the day's review places left (ASPIRATION_REVIEWS_PER_DAY for the whole republic)
export function reviewQueue(S: State, q: { scope: 'city' | 'nation'; city?: string | null }) {
  const s = A(S); const left = reviewsLeft(S);
  if (left <= 0) return [];
  return s.list.filter((x: any) => x.status === 'review' && !x.takenBy && x.scope === q.scope && (q.scope === 'nation' || x.city === q.city))
    .sort((x: any, y: any) => x.thresholdDay - y.thresholdDay || Number(x.id.slice(4)) - Number(y.id.slice(4))).slice(0, left);
}
export function reviewsLeft(S: State) { const s = A(S); if (s.reviews.day !== S.day) s.reviews = { day: S.day, n: 0 }; return ASPIRATION_LIMITS.reviewsPerDay - s.reviews.n; }
// a reviewer takes one aspiration (it counts against the day's places at once; each aspiration is reviewed once)
export function takeReview(ctx: Ctx, id: string, byId: string) {
  const { S } = ctx; const x: any = find(S, id); const by: any = who(S, byId);
  if (!x || x.status !== 'review' || x.takenBy) return { error: 'not waiting for review' };
  if (!by || !by.office) return { error: 'only an official reviews an aspiration' };
  if (x.scope === 'city' && !(by.office === 'mayor' && by.city === x.city)) return { error: 'a city\'s aspiration is reviewed by its Mayor' };
  if (x.scope === 'nation' && !['council', 'president', 'vice_president', 'minister'].includes(by.office) && S.cabinet?.speaker !== by.id) return { error: 'a nation\'s aspiration is reviewed by the Council' };
  if (reviewsLeft(S) <= 0) return { error: `at most ${ASPIRATION_LIMITS.reviewsPerDay} reviews a day` };
  A(S).reviews.n++; x.takenBy = by.id;
  return { ok: true, aspiration: aspirationAsData(x) };
}
// the decision: 'adopt' with the policy written for it (proposePolicy(..., aspirationId)), or 'decline' with a reason.
// checkError (Security #1710 c, #1929): the policy check's own error when the policy written for it was refused; only
// its explicit "duplicate:" code can make a decline an answer, never the words of the reason
export function decideAspiration(ctx: Ctx, id: string, byId: string, d: { decision: 'adopt' | 'decline'; reason: string; policyId?: string | null; checkError?: string | null }) {
  const { S } = ctx; const s = A(S); const x: any = find(S, id);
  if (!x || x.status !== 'review' || x.takenBy !== byId) return { error: 'take the review first (takeReview)' };
  // the reason in people's words (K6): a policy check's code ("params.job: a job of the catalog") becomes a sentence
  const reason = cleanText(humanReason(d?.reason), 300);
  if (reason.length < 4) return { error: 'reason: a public reason, 4 to 300 characters' };
  if (borderCheck({ text: reason }, 2)) return { error: 'reason: refused by the border rules' };
  let policyId: string | null = null;
  if (d?.decision === 'adopt') {
    const p = ((S as any).policies?.list || []).find((y: any) => y.id === d.policyId);
    if (!p || p.aspirationId !== x.id) return { error: 'adopt: name the policy written for this aspiration (proposePolicy with aspirationId)' };
    policyId = p.id;
  } else if (d?.decision !== 'decline') return { error: 'decision: adopt or decline' };
  // a decline because the same policy is already in force is not a "no": it is answered, but only on the policy
  // check's explicit code (checkError "duplicate:") AND when a policy in force does exactly what it asks; the alike ones
  // are answered with it only when that same policy does exactly what each of them asks too
  if (d.decision === 'decline' && typeof d?.checkError === 'string' && /^duplicate:/.test(d.checkError)) {
    const same = askSame(ctx, x);
    if (same) {
      answer(ctx, x, same, byId);
      for (const y of likeIt(S, x)) if (askSame(ctx, y)?.policyId === same.policyId) answer(ctx, y, same, byId, x.id);
      return { ok: true, answered: true };
    }
  }
  const decide = (y: any, via: string | null) => {
    y.status = d.decision === 'adopt' ? 'adopted' : 'declined'; y.takenBy = null;
    y.response = { by: byId, day: S.day, decision: y.status, reason, policyId, ...(via ? { via } : {}) };
    s.stats[y.status]++;
    ctx.record?.('aspiration_decided', byId, { id: y.id, decision: y.status, reason, policyId, supporters: y.supporters.length, ...(via ? { via } : {}) });
  };
  decide(x, null);
  // one decision answers every aspiration waiting for review in the same city, on the same topic, in much the same
  // words (K6): they are the same request, and none of them waits in the queue for it again
  const alike = likeIt(S, x); for (const y of alike) decide(y, x.id);
  const by: any = who(S, byId);
  ctx.say?.(x.scope === 'city' ? 'cityhall' : 'parliament', byId, `${x.status === 'adopted' ? 'Adopted' : 'Declined'}: the aspiration "${x.text}" (${x.supporters.length} supporters${alike.length ? `, and ${alike.length} like it` : ''}). ${reason}${policyId ? ` Policy ${policyId}.` : ''}`, { kind: 'aspiration', aspirationId: x.id, decision: x.status, by: by?.name || byId });
  return { ok: true, alike: alike.map((y: any) => y.id) };
}
// the other aspirations waiting for review that are the same request: same scope and city, same topic, similar words,
// AND the same direction (more/less, raise/lower, +5/-5) and the same groups and kinds named (Security #1710 b,
// #1928: "lower the tax" and "raise the tax" share their words but not their wish). Any doubt (a direction unclear in
// either): not the same request, it keeps its own place in the queue
export function sameRequest(a: string, b: string) {
  if (!similar(a, b)) return false;
  const x = intentOf(a), y = intentOf(b);
  return !!x.dir && x.dir === y.dir && x.groups.join() === y.groups.join() && x.kinds.join() === y.kinds.join();
}
function likeIt(S: State, x: any) {
  return A(S).list.filter((y: any) => y !== x && y.status === 'review' && y.scope === x.scope && (y.city || null) === (x.city || null) && y.topic === x.topic && sameRequest(y.text, x.text));
}
// once a republic day (server.mjs): open ones with too few supporters expire after their days
export function aspirationsTick(ctx: Ctx) {
  const { S } = ctx; const s = A(S);
  if (s.tickDay === S.day) return null;
  s.tickDay = S.day; let n = 0;
  // the owner's rule of 29 Dec, on the record once: aspirations too wait for graduation (supports already given stay)
  if (s.graduateRule == null) {
    s.graduateRule = S.day;
    if (!ctx.ledgerHas?.('aspiration_rule_changed', { rule: 'wait_graduate' })) {
      ctx.record?.('aspiration_rule_changed', 'owner', { rule: 'wait_graduate', who: 'citizens still in training (enrolled, not graduated)', from: 'the day they graduate', covers: ['voicing aspirations', 'supporting aspirations'], threshold: 'counted among the citizens who may back them', unchanged: 'supports already given stay' });
      ctx.say?.('parliament', 'state', 'New rule: citizens still in their training voice and back aspirations from the day they graduate, as with the vote and petitions. Supports already given stay.', { kind: 'law' });
    }
  }
  // an open one that already has enough backing under today's threshold goes to review (e.g. after the threshold was
  // lowered, 19 Nov: 2% -> 1%), before any expires
  for (const x of s.list) if (x.status === 'open') check(ctx, x);
  for (const x of s.list) if (x.status === 'open' && S.day - x.day >= ASPIRATION_LIMITS.ttlDays) {
    x.status = 'expired'; s.stats.expired++; n++;
    ctx.record?.('aspiration_expired', 'state', { id: x.id, supporters: x.supporters.length, need: threshold(S, x) });
  }
  // no aspiration waits for review more than REVIEW_WAIT_DAYS (K6): past that it is answered by the offline rules, with
  // the honest reason (a policy in force already does it, or nobody could review it in time); the oldest first, at most
  // OVERDUE_PER_DAY a day (the old queue is cleared that way too). Adopted, declined and answered ones never change.
  const due = s.list.filter((x: any) => x.status === 'review' && S.day - (Number(x.thresholdDay) || x.day || 0) > ASPIRATION_LIMITS.reviewWaitDays)
    .sort((x: any, y: any) => (x.thresholdDay || 0) - (y.thresholdDay || 0) || Number(x.id.slice(4)) - Number(y.id.slice(4))).slice(0, ASPIRATION_LIMITS.overduePerDay);
  let answered = 0, closed = 0;
  for (const x of due) {
    if (x.status !== 'review') continue; // answered with an earlier one of the same request
    const same = askSame(ctx, x);
    if (same) { answer(ctx, x, same); answered++; continue; }
    x.status = 'declined'; x.takenBy = null;
    x.response = { by: 'state', day: S.day, decision: 'declined', policyId: null, offline: true,
      reason: `Nobody could review this in time (${ASPIRATION_LIMITS.reviewWaitDays} days), so the offline rules close it: no policy was written for it. It can be raised again.` };
    s.stats.declined++; s.stats.overdue = (s.stats.overdue || 0) + 1; closed++;
    ctx.record?.('aspiration_decided', 'state', { id: x.id, decision: 'declined', reason: 'not reviewed in time (offline rules)', policyId: null, supporters: x.supporters.length });
  }
  return { expired: n, answered, closed };
}

// ---------------------------------------------------------------- what citizens, officials and the public see
// an aspiration as data in another's prompt: its words inside << >> (they cannot close it)
// (with the idea's name and what its author noticed, when given: each inside its own << >>)
const fenced = (t: unknown) => `<<${String(t).replace(/[<>]/g, '')}>>`;
export const aspirationAsData = (x: any) => `${x.id} [${x.topic}, ${x.scope === 'city' ? x.city : 'nation'}, ${x.supporters.length} supporters] ${fenced(x.text)}${x.name ? `, named ${fenced(x.name)}` : ''}${x.noticed ? `, noticed ${fenced(x.noticed)}` : ''}`;
// the most supported open aspirations a citizen of `city` may support (their city's and the nation's), for the
// 'voice' act's prompt (the People box)
export function openFor(S: State, city: string | null, n = 5) {
  return A(S).list.filter((x: any) => x.status === 'open' && (x.scope === 'nation' || x.city === city))
    .sort((x: any, y: any) => y.supporters.length - x.supporters.length || x.day - y.day).slice(0, Math.max(1, Math.min(5, n)));
}
const roleOf = (a: any) => (a?.office ? ROLES[a.office]?.title || 'Official' : 'Citizen');
export function aspirationView(S: State, x: any) {
  const au: any = who(S, x.author), by: any = x.response ? who(S, x.response.by) : null;
  return { id: x.id, topic: x.topic, scope: x.scope, city: x.city || null, text: x.text, author: au ? { id: au.id, name: au.name } : null,
    supporters: x.supporters.length, need: threshold(S, x), cities: x.cities.length, day: x.day, status: x.status, reviewDue: x.reviewDue,
    response: x.response ? { by: by ? { id: by.id, name: by.name, role: roleOf(by) } : null, day: x.response.day, decision: x.response.decision, reason: x.response.reason, policyId: x.response.policyId } : null };
}
// GET /api/aspirations: newest first within each status order (review, open by supporters, then decided), 20 a page
export function aspirationList(S: State, q: { scope?: string | null; city?: string | null; status?: string | null; page?: number }) {
  const order: Record<string, number> = { review: 0, open: 1, adopted: 2, declined: 2, answered: 2, expired: 3 };
  const list = A(S).list.filter((x: any) => (!q.scope || x.scope === q.scope) && (!q.city || x.city === q.city) && (!q.status || x.status === q.status))
    .sort((x: any, y: any) => order[x.status] - order[y.status] || (x.status === 'open' ? y.supporters.length - x.supporters.length : 0) || Number(y.id.slice(4)) - Number(x.id.slice(4)));
  const page = Math.max(1, Math.min(100, Math.round(Number(q.page) || 1)));
  return { total: list.length, page, size: 20, aspirations: list.slice((page - 1) * 20, page * 20).map((x: any) => aspirationView(S, x)) };
}
// a citizen's own: what they wrote and what they back (the last 5 of each, newest first)
export function citizenAspirations(S: State, id: string) {
  const brief = (x: any) => ({ id: x.id, topic: x.topic, text: x.text, status: x.status, supporters: x.supporters.length, need: threshold(S, x), policyId: x.response?.policyId || null });
  const all = A(S).list;
  return { wrote: all.filter((x: any) => x.author === id).slice(-5).reverse().map(brief), supported: all.filter((x: any) => x.author !== id && x.supporters.includes(id)).slice(-5).reverse().map(brief) };
}
export function aspirationSummary(S: State) {
  const s = A(S); const by = (st: string) => s.list.filter((x: any) => x.status === st).length;
  return { open: by('open'), review: by('review'), adopted: by('adopted'), declined: by('declined'), answered: by('answered'), reviewsLeft: Math.max(0, reviewsLeft(S)), stats: { ...s.stats } };
}
