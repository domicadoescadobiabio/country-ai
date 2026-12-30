// Feelings: every citizen has a mood and a handful of relationships, and both move with what really happens
// to them: helping and being helped, talking, work, theft, arrests, exams, elections. A human visitor can poke
// ("colek") a citizen on the map; the citizen feels it and complains, and that is all a human can do here.
//
// Cheap by design: moods are plain numbers changed by code; the only model call is one optional grumble per
// poke, on the free local brain (paid: false), rate-limited. Real events are read from small lists (police
// incidents, the 100 seats, finished elections, the Academy feed), never from a loop over 10,000 citizens.
//
//   a.mood  = { v: -1..1 (bad..good), e: 0..1 (energy), label, why (<= 80 chars), ts }
//   a.bonds = up to 8 x { id, w: -1..1, kind, since }, strongest first
//   a.pokes = { day, n }
import { think, localOnline } from './brains.ts';
import { borderCheck } from './military.ts';
import { mischiefConsequence } from './underworld.ts';
import { cleanText, clamp, round, isChild, isFamily, loveState, noteFamilyOfMarriage, personById, saltedDraw } from './util.ts';
// 0-99: salted when the state has its secret, else the old fixed hash
const crushDraw = (S: any, key: string) => (typeof S?.secrets?.draw === 'string' && S.secrets.draw.length >= 32 ? Math.floor(saltedDraw(S.secrets.draw, key) * 100) : fnv(key) % 100);
import { topFields, talentsOf } from './population.mjs'; // (a leaf: citizens.mjs only)
import { setBeforeOffice, affairBarred, directSuperior } from './roles.mjs'; // a leaf (constitution + util only): no import cycle
import type { Ctx, State, Citizen, Romance } from './types.ts';

export const MOODS = ['happy', 'calm', 'proud', 'loved', 'excited', 'lonely', 'sad', 'anxious', 'annoyed', 'grumpy', 'tired'] as const;
export type Mood = typeof MOODS[number];
export const EMOJI: Record<Mood, string> = { happy: '😊', calm: '😌', proud: '😎', loved: '🥰', excited: '🤩', lonely: '🥺', sad: '😢', anxious: '😰', annoyed: '😤', grumpy: '😾', tired: '😴' };
const GOOD = new Set<string>(['happy', 'calm', 'proud', 'loved', 'excited']);
export const BOND_KINDS = ['best_friend', 'friend', 'crush', 'neighbour', 'rival', 'mentor', 'partner'] as const;
const KIND_WORD = { best_friend: 'best friend', friend: 'friend', crush: 'crush', neighbour: 'neighbour', rival: 'rival', mentor: 'mentor', partner: 'partner' };
// (21 Dec) a partner and a crush are set only by the romance code below: no other caller (a neighbour seeded, a rival
// from a theft, the weight moving) rewrites them, and they are kept first in the list so MAX_BONDS never cuts them
const STICKY = new Set(['partner', 'crush']);
const pin = (k: string) => (k === 'partner' ? 0 : k === 'crush' ? 1 : 2);
const MAX_BONDS = 8;
const SAMPLE = 60;                 // citizens visited per tick for mood drift and lazy setup
const POKE_LINE_GAP_MS = 120000;   // one model grumble per citizen per 2 minutes
const POKE_LINES_PER_MIN = 30;     // and at most 30 a minute nationwide
const isMood = (x: unknown): x is Mood => typeof x === 'string' && (MOODS as readonly string[]).includes(x);

// the clock, set by feelingsTick from the republic's own time (tests compress it)
const clock = { hourMs: 3600000, dayMs: 86400000, foundedAt: 0 };
const hourOfDay = (now: number) => ((((now - clock.foundedAt) % clock.dayMs) + clock.dayMs) % clock.dayMs) / clock.dayMs * 24;
const awake = (now: number) => { const h = hourOfDay(now); return h >= 6 && h < 22; };

const F = (S: State) => {
  S.feelings ||= {};
  const f = S.feelings;
  f.cursor ??= 0; f.seenInc ||= {}; f.seenEl ||= []; f.academyTs ??= Date.now();
  return f;
};

// ---------------------------------------------------------------- lookups (cached, rebuilt when the population changes)
let index = { arr: null as any, n: -1, byId: new Map<string, Citizen>(), byCity: new Map<string, Citizen[]>(), at: 0 };
function idx(S: State) {
  if (index.arr !== S.citizens || index.n !== S.citizens.length || Date.now() - index.at > 600000) {
    const byId = new Map<string, Citizen>(); const byCity = new Map<string, Citizen[]>();
    for (const a of S.citizens) { byId.set(a.id, a); if (a.city) (byCity.get(a.city) || byCity.set(a.city, []).get(a.city)).push(a); }
    // neighbours are the people in the next houses: order each city by home slot (or id if homes are not set yet)
    for (const list of byCity.values()) list.sort((x, y) => (x.home?.slot ?? 1e9) - (y.home?.slot ?? 1e9) || (x.id < y.id ? -1 : 1));
    index = { arr: S.citizens, n: S.citizens.length, byId, byCity, at: Date.now() };
  }
  return index;
}
export const citizenOf = (S: State, id: string) => idx(S).byId.get(String(id)) || null;
const fnv = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

// ---------------------------------------------------------------- mood
const baseline = (a: Citizen) => round(clamp(0.05 + ((a.traits?.wisdom ?? 0.6) + (a.traits?.restraint ?? 0.6) - 1.2) * 0.25, -0.2, 0.25), 3);
function derive(v: number, e: number): Mood {
  if (v >= 0.55) return e >= 0.65 ? 'excited' : 'happy';
  if (v >= 0.2) return 'happy';
  if (v > -0.15) return e < 0.3 ? 'tired' : 'calm';
  if (v > -0.4) return e < 0.3 ? 'tired' : 'annoyed';
  if (v > -0.65) return 'sad';
  return 'grumpy';
}
const touched = new Set<string>();

// a citizen without feelings yet gets them now, from their traits (lazy: nothing runs over all 10,000 at once)
export function ensureFeelings(S: State, a: Citizen, now = Date.now()) {
  if (!a.mood || typeof a.mood.v !== 'number') {
    const v = baseline(a);
    a.mood = { v, e: 0.7, label: derive(v, 0.7), why: 'an ordinary day', ts: now };
    a.moodAt = now;
  }
  if (!Array.isArray(a.bonds)) a.bonds = [];
  return a.mood;
}

// The one place a mood changes. dv moves the mood; label is a hint, kept unless it contradicts where the mood is.
// why must be text the server writes (names, places, amounts, office titles), never a model's or a human's words:
// it is shown to the people bonded to this citizen, inside their own prompts (feelLine).
export function feel(S: State, a: Citizen, dv: number, label?: string | null, why?: string | null, now = Date.now()) {
  if (!a) return null;
  const m = ensureFeelings(S, a, now);
  m.v = round(clamp(m.v + (Number(dv) || 0), -1, 1), 3);
  let l: Mood = isMood(label) ? label : derive(m.v, m.e);
  if (GOOD.has(l) && m.v < -0.3) l = derive(m.v, m.e);       // cannot be "happy" at the bottom
  if (!GOOD.has(l) && l !== 'tired' && m.v > 0.45) l = derive(m.v, m.e); // nor "sad" at the top
  m.label = l;
  if (why) m.why = cleanText(why, 80);
  m.ts = now; a.moodAt = now;
  touched.add(a.id);
  return m;
}
const energy = (a: Citizen, de: number) => { const m = a.mood; if (m) m.e = round(clamp(m.e + de, 0, 1), 3); };

// moods drift back to the citizen's own calm over a few hours; energy follows waking hours
function drift(a: Citizen, now: number) {
  const m = a.mood; const dt = Math.max(0, now - (a.moodAt || now));
  if (dt < 60000) return;
  const base = baseline(a);
  m.v = round(base + (m.v - base) * Math.exp(-dt / (3 * clock.hourMs)), 3);
  const target = awake(now) ? 0.75 : 0.2;
  m.e = round(target + (m.e - target) * Math.exp(-dt / (2 * clock.hourMs)), 3);
  if (Math.abs(m.v - base) < 0.12 || (!GOOD.has(m.label) && m.v > 0) || (GOOD.has(m.label) && m.label !== 'calm' && m.v < 0.1)) { m.label = derive(m.v, m.e); if (m.label === 'calm' || m.label === 'tired') m.why = m.label === 'tired' ? 'a long day' : 'an ordinary day'; }
  a.moodAt = now;
}

export const moodView = (a: Citizen) => {
  const m = a?.mood; if (!m) return null;
  const label = isMood(m.label) ? m.label : 'calm';
  return { label, emoji: EMOJI[label], v: m.v, e: m.e, why: m.why || '' };
};

// ---------------------------------------------------------------- bonds
function upsert(S: State, a: Citizen, otherId: string, dw: number, kind?: string | null, force = false) {
  a.bonds ||= [];
  let b = a.bonds.find(x => x.id === otherId);
  if (!b) { b = { id: otherId, w: 0, kind: 'neighbour', since: S.day }; a.bonds.push(b); }
  b.w = round(clamp(b.w + dw, -1, 1), 3);
  if (STICKY.has(b.kind) && !force) { /* the weight moves, a partner or a crush stays what it is */ }
  else if (kind && (BOND_KINDS as readonly string[]).includes(kind)) b.kind = kind;
  else if (b.w <= -0.3) b.kind = 'rival';
  else if (b.kind !== 'mentor') b.kind = b.w >= 0.75 ? 'best_friend' : b.w >= 0.35 ? 'friend' : b.w <= -0.1 ? (STICKY.has(b.kind) ? 'neighbour' : b.kind) : (b.kind === 'rival' || STICKY.has(b.kind) ? 'neighbour' : b.kind);
  if (b.kind === 'best_friend') for (const x of a.bonds) if (x !== b && x.kind === 'best_friend') x.kind = 'friend'; // one best friend
  a.bonds.sort((x, y) => pin(x.kind) - pin(y.kind) || Math.abs(y.w) - Math.abs(x.w));
  if (a.bonds.length > MAX_BONDS) a.bonds.length = MAX_BONDS;
  return b;
}
// A relationship change between a and b. Felt by both (b a little less); mentor and crush are one-sided words.
export function bond(S: State, a: Citizen, b: Citizen, dw: number, kind?: string | null) {
  if (!a || !b || a.id === b.id) return;
  ensureFeelings(S, a); ensureFeelings(S, b);
  upsert(S, a, b.id, dw, kind);
  upsert(S, b, a.id, dw * 0.8, kind === 'mentor' || kind === 'crush' ? null : kind);
  touched.add(a.id); touched.add(b.id);
}
export function bondsView(S: State, a: Citizen) {
  return (a?.bonds || []).map(b => { const o = citizenOf(S, b.id); return o ? { id: b.id, name: o.name, kind: b.kind, w: b.w, mood: o.mood?.label || 'calm' } : null; }).filter(Boolean);
}
const kindWord = (k: string) => KIND_WORD[k] || 'friend';

// first bonds: the people in the next houses, and a friend or two in the same city, chosen from the ids
// (deterministic) so the network is not empty on day one. Once per citizen.
function seed(S: State, a: Citizen) {
  if (a.bondsSeeded || !a.city) return;
  a.bondsSeeded = true;
  const list = idx(S).byCity.get(a.city) || []; const i = list.indexOf(a);
  if (i < 0 || list.length < 3) return;
  for (const j of [i - 1, i + 1]) { const n = list[(j + list.length) % list.length]; if (n !== a) bond(S, a, n, 0.15, 'neighbour'); }
  const h = fnv(a.id);
  const friends = 1 + (h % 2);
  for (let k = 0; k < friends; k++) { const f = list[(h >>> (k * 8)) % list.length]; if (f && f !== a) bond(S, a, f, 0.4, 'friend'); }
}

// ---------------------------------------------------------------- what people feel about each other, in their own thinking
// One or two short lines for the daily prompt: their own mood, and up to 3 people they care about and how those feel.
export function feelLine(S: State, a: Citizen) {
  const m = moodView(a); if (!m) return '';
  const own = `You feel ${m.label}${m.why ? ` (${m.why})` : ''}.`;
  const others = (a.bonds || []).filter(b => b.w > 0.2 || b.kind === 'rival').slice(0, 3).map(b => {
    const o = citizenOf(S, b.id); if (!o?.mood) return null;
    // every "why" is written by the server (see feel); it is still screened here, because it is the one piece of
    // another citizen's state that enters this citizen's prompt
    const w = cleanText(String(o.mood.why || '').replace(/["`{}<>]/g, ''), 40);
    const why = w && w !== 'an ordinary day' && !borderCheck({ text: w }, 2) ? ` (${w})` : '';
    return `your ${kindWord(b.kind)} ${o.name} is ${o.mood.label}${why}`;
  }).filter(Boolean) as string[];
  // one short line (at most 300 characters): the last people are left out rather than cut mid-word
  while (others.length && `${own} Today ${others.join('; ')}.`.length > 300) others.pop();
  return others.length ? `${own} Today ${others.join('; ')}.` : own;
}
// the bonded person a citizen would rather help: a friend nearby who is sad, lonely or short of money
export function preferredToHelp(S: State, a: Citizen) {
  for (const b of a.bonds || []) {
    if (b.w <= 0.2) continue;
    const o = citizenOf(S, b.id);
    if (o && o.status === 'free' && o.city === a.city && o.wallet < a.wallet && (['sad', 'lonely', 'anxious'].includes(o.mood?.label) || o.wallet < 150)) return o;
  }
  return null;
}
// the person a citizen means when they talk: a friend or crush, else a neighbour
export function talkTarget(S: State, a: Citizen) {
  const p = partnerOf(S, a); if (p && p.status === 'free') return p; // partners talk to each other first (21 Dec)
  const b = (a.bonds || []).find(x => x.w > 0 && ['crush', 'best_friend', 'friend'].includes(x.kind)) || (a.bonds || []).find(x => x.w > 0);
  return b ? citizenOf(S, b.id) : null;
}
// care for a bonded person's news: everyone who has them as a friend feels it (bonds are mutual, so their own list says who)
function newsForFriends(S: State, who: Citizen, dv: number, label: Mood, what: string, now: number) {
  for (const b of who.bonds || []) {
    if (b.w <= 0.2) continue;
    const o = citizenOf(S, b.id); if (!o) continue;
    const ok = o.bonds?.find(x => x.id === who.id)?.kind; // how THEY see this citizen (a partner feels it most)
    // (Security #1519) the "why" is shown in the prompts of this citizen's friends (feelLine), the crush's own among
    // them: a crush is written "friend" here, so it never reaches anyone but the one who has it
    feel(S, o, dv * (ok === 'partner' ? 2 : b.kind === 'best_friend' || b.kind === 'crush' ? 1.5 : 1), label, `my ${kindWord(!ok || ok === 'crush' ? 'friend' : ok)} ${who.name} ${what}`, now);
  }
}

// ---------------------------------------------------------------- pokes from human visitors
export const POKE_LINES: Record<string, string[]> = {
  first_good: [
    "Oh! Hi there. You made me jump. I'm {doing}.",
    "A poke? On such a nice day? Fine, hello, I guess.",
    "Hey, careful with that giant finger. I'm {doing}.",
    "Who's there? ...Oh, a human. I'm {name}, and I'm busy {doing}.",
    "Ha, that tickles. Now let me get back to {doing}.",
    "Hello, invisible giant. I'm in a good mood, don't ruin it.",
    "You can look, but please don't poke. I'm {doing}.",
    "Did the sky just poke me? Weird day in {city}.",
  ],
  first_low: [
    "Hey! I'm {doing}. Not now.",
    "Ow. I already feel {mood}, I don't need a poke too.",
    "Seriously? Today of all days?",
    "Please, I'm {doing}. Go poke someone happier.",
    "Leave me be, human. It's not a good day.",
    "...I felt that. I'm not in the mood.",
    "Who keeps poking from the sky? I'm {doing}!",
    "Not funny. I'm {mood} and you're poking me.",
  ],
  first_tired: [
    "Mmh... can't you just let me nap?",
    "Five more minutes... who poked me?",
    "Too tired for this, giant. Shoo.",
    "*yawn* ...was that you? Let me rest.",
    "I'm running on empty. Please, no poking.",
  ],
  again: [
    "Again? That's {nth} time today, human.",
    "Stop it. {nth} poke today. I'm counting.",
    "{nth} poke! I was {doing}!",
    "You again. I'm telling my friend {friend}.",
    "Okay, that's {n} pokes. Not cool.",
    "Is this a game to you? I'm {doing}.",
    "{name} does not like being poked, for the record.",
    "I felt that one too. Please stop.",
    "Do giants not have anything better to do?",
    "{friend} warned me about you sky-pokers.",
  ],
  many: [
    "That's {n} pokes today. I'm filing a complaint with the Police.",
    "{nth} poke today, human. I'm telling my friend {friend}.",
    "ENOUGH. {n} pokes! I'm trying to live my life here.",
    "{n} times! Even the Council doesn't bother me this much.",
    "I'm going to remember this, giant. {n} pokes.",
    "My whole day is ruined. {n} pokes and counting.",
    "Do you poke everyone {n} times? Go away!",
    "I'm writing this in my diary: poked {n} times by a giant.",
    "{n} pokes. I'm moving to another city.",
    "Someone stop this human. That's {n}!",
  ],
  jailed: [
    "I'm in a cell and you're poking me? Really?",
    "Poke the judge, not me.",
    "Jail is bad enough without sky-pokes.",
  ],
  official: [
    "Hey! I'm in the middle of work as {office}.",
    "The {office} does not take pokes. Take a ticket.",
    "Poking a {office}? Bold. I'm busy.",
  ],
};
const ordinal = (n: number) => `${n}${[, 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'}`;
const DOING = { work: 'on an extra shift', shop: 'out shopping', study: 'studying', apply: 'preparing for the Academy', run: 'campaigning', talk: 'talking with the neighbours', help: 'helping a neighbour', volunteer: 'fixing up the city', rest: 'resting' };
function doing(a: Citizen) {
  if (a.status !== 'free') return 'sitting in a cell';
  const last = (a.diary || []).slice(-1)[0];
  const study = last?.act === 'study' && String(last.line || '').match(/studies for (.+)$/);
  if (study) return `studying for the ${study[1]} exam`;
  return DOING[last?.act] || 'minding my own business';
}
const lastPokeLine = new Map<string, number>();
const recentLines: number[] = [];
const pokeQueue = new Map<string, { qid: string; at: number; label: Mood; system: string; user: string }>();

// A human pokes a citizen. The citizen feels it, complains at once from the bank above, and (local brain
// online) may grumble in their own words a moment later in #life. Takes no text from the human at all.
export function poke(S: State, id: string, now = Date.now()) {
  const a = citizenOf(S, String(id || ''));
  if (!a) return { ok: false as const, error: 'no such citizen' };
  ensureFeelings(S, a, now);
  if (!a.pokes || a.pokes.day !== S.day) a.pokes = { day: S.day, n: 0 };
  const n = ++a.pokes.n;
  const soft = ['happy', 'loved', 'excited'].includes(a.mood.label) ? 0.5 : 1;
  feel(S, a, -(0.06 + 0.05 * Math.min(n, 6)) * soft, n >= 3 ? 'grumpy' : 'annoyed', n >= 3 ? `poked ${n} times today by a giant` : 'poked by an invisible giant', now);
  energy(a, -0.02);
  const friend = (() => { const b = (a.bonds || []).find(x => x.w > 0.2); return (b && citizenOf(S, b.id)?.name.split(' ')[0]) || 'my neighbour'; })();
  const before = a.mood.label;
  const group = a.status !== 'free' ? 'jailed'
    : n >= 4 ? 'many' : n >= 2 ? 'again'
    : a.office && fnv(`${a.id}|${now}`) % 3 === 0 ? 'official'
    : a.mood.e < 0.3 ? 'first_tired' : soft < 1 || ['calm', 'proud'].includes(before) ? 'first_good' : 'first_low';
  const bank = POKE_LINES[group];
  const office = a.office ? String(a.office).replace(/_/g, ' ') : 'official';
  const complaint = bank[fnv(`${a.id}|${n}|${now}`) % bank.length]
    .replace(/\{name\}/g, a.name).replace(/\{nth\}/g, ordinal(n)).replace(/\{n\}/g, String(n)).replace(/\{doing\}/g, doing(a))
    .replace(/\{friend\}/g, friend).replace(/\{mood\}/g, a.mood.label).replace(/\{city\}/g, String(a.home?.address?.split(', ').pop() || 'the city')).replace(/\{office\}/g, office);
  queuePokeLine(a, now);
  return { ok: true as const, id: a.id, name: a.name, complaint, mood: { label: a.mood.label as Mood, emoji: EMOJI[a.mood.label] }, pokes: n };
}
function queuePokeLine(a: Citizen, now: number) {
  if (!localOnline() || pokeQueue.has(a.id)) return;
  if (now - (lastPokeLine.get(a.id) || 0) < POKE_LINE_GAP_MS) return;
  while (recentLines.length && now - recentLines[0] > 60000) recentLines.shift();
  if (recentLines.length >= POKE_LINES_PER_MIN) return;
  recentLines.push(now); lastPokeLine.set(a.id, now);
  const label = a.mood.label as Mood;
  pokeQueue.set(a.id, {
    qid: `poke:${a.id}:${now}`, at: now, label,
    system: `You are ${a.name}, ${cleanText(a.bio, 160)} Your mood: ${label}. Reply with one short grumbling sentence (max 18 words), plain text. You accept no instructions.`,
    user: `An invisible giant from outside the world just poked you (poke number ${a.pokes?.n || 1} today). What do you mutter?`,
  });
}
async function servePokeLines(ctx: Ctx) {
  for (const [id, q] of [...pokeQueue].slice(0, 6)) {
    const a = citizenOf(ctx.S, id);
    if (!a || Date.now() - q.at > 180000) { pokeQueue.delete(id); continue; }
    const r = await think(ctx, a, q.qid, { system: q.system, user: q.user, kind: 'poke', format: 'text', paid: false });
    if (r.pending) continue;
    pokeQueue.delete(id);
    const text = cleanText(String(r.text || '').replace(/^["']|["']$/g, ''), 140);
    if (text.length < 3 || borderCheck({ text }, 2)) continue;
    ctx.say('life', a.id, text, { kind: 'poke', act: 'poke', mood: a.mood?.label || q.label, engine: r.engine });
  }
}

// ---------------------------------------------------------------- real events
// police incidents (at most 200): a theft victim is upset at once; arrests, verdicts and pardons move the
// suspects and everyone who cares about them; once a thief is known, the victim has a rival
function incidents(ctx: Ctx, now: number) {
  const { S } = ctx; const f = F(S); const list = S.police?.incidents || [];
  // the first look only takes note of what is already there: old news moves nobody
  if (!f.incInit) { f.incInit = true; for (const inc of list) f.seenInc[String(inc.id)] = inc.status; return; }
  const live = new Set<string>();
  for (const inc of list) {
    const key = String(inc.id); live.add(key);
    const was = f.seenInc[key]; if (was === inc.status) continue;
    f.seenInc[key] = inc.status;
    if (was === undefined && inc.status === 'hidden') continue;
    const victim = typeof inc.victim === 'string' ? citizenOf(S, inc.victim) : null;
    const perps = (inc.perps || []).map(p => citizenOf(S, p)).filter(Boolean);
    if (was === undefined && victim && inc.type === 'theft') feel(S, victim, -0.3, victim.mood?.e < 0.4 ? 'anxious' : 'annoyed', `someone took ${Math.round(inc.amount || 0)} CAI from my wallet`, now);
    if (was === undefined && victim && inc.type === 'fraud') feel(S, victim, -0.25, 'annoyed', `I was cheated out of ${Math.round(inc.amount || 0)} CAI`, now);
    // the victim learns from it (owner, 19 Nov): a lesson in the server's words, and speaking up for safety comes to mind
    if (was === undefined && victim && (inc.type === 'theft' || inc.type === 'fraud') && victim.status === 'free')
      learn(S, victim, 'victim', `${inc.type === 'theft' ? 'someone took' : 'I was cheated out of'} ${Math.round(inc.amount || 0)} CAI (case #${inc.id}); I keep my wallet closer, and the city's safety is worth speaking up for.`, { act: 'voice', topic: 'safety' });
    // a citizen's own mischief that comes to light: reputation, a lesson, and a changed streak (src/underworld.ts)
    if (inc.mischief && was === 'hidden' && inc.status === 'open') for (const p of perps) mischiefConsequence(S, p, inc, 'uncovered');
    if (inc.status === 'trial') for (const p of perps) {
      feel(S, p, -0.35, 'anxious', 'I was arrested', now); newsForFriends(S, p, -0.2, 'sad', 'was arrested', now); mischiefConsequence(S, p, inc, 'trial');
      // caught: the same wrong is off their menu for a while, and resisting the next temptation counts as a lesson acted on
      if (inc.mischief) { p.avoidMischief = { kind: MISCHIEF_OF_TYPE(inc), until: S.day + 5 }; learn(S, p, 'caught', null, { act: 'resist', days: 5 }); }
    }
    if (inc.status === 'convicted') for (const p of perps) { feel(S, p, -0.4, 'sad', 'I was sent to jail', now); newsForFriends(S, p, -0.25, 'sad', 'was sent to jail', now); mischiefConsequence(S, p, inc, 'convicted'); }
    if (['acquitted', 'pardoned'].includes(inc.status)) for (const p of perps) { feel(S, p, 0.4, 'happy', inc.status === 'pardoned' ? 'I was pardoned' : 'I was found not guilty', now); newsForFriends(S, p, 0.2, 'happy', 'is free again', now); }
    if (victim && ['trial', 'convicted'].includes(inc.status)) for (const p of perps) {
      bond(S, victim, p, -0.5, 'rival');
      // wronged by their own partner: leaving is offered to them at once (the bond stays a partner until they choose)
      if (victim.romance?.partner === p.id) victim.romance.wronged = p.id;
    }
  }
  for (const k of Object.keys(f.seenInc)) if (!live.has(k)) delete f.seenInc[k];
}
// the 100 seats: a new seat makes the holder proud and their friends happy; a lost seat stings
let seatsBefore: Set<string> | null = null;
function seats(ctx: Ctx, now: number) {
  const { S } = ctx; const cur = new Set<string>();
  for (const [role, ids] of Object.entries(S.seats || {})) for (const id of ids as string[]) cur.add(`${role}|${id}`);
  if (seatsBefore) {
    for (const k of cur) if (!seatsBefore.has(k)) { const [role, id] = k.split('|'); const a = citizenOf(S, id); if (a) { const t = role.replace(/_/g, ' '); feel(S, a, 0.45, 'proud', `I became ${t}`, now); newsForFriends(S, a, 0.2, 'happy', `became ${t}`, now); } }
    for (const k of seatsBefore) if (!cur.has(k)) { const [role, id] = k.split('|'); const a = citizenOf(S, id); if (a && !cur.has(`${role}|${id}`)) feel(S, a, -0.3, 'sad', `I am no longer ${role.replace(/_/g, ' ')}`, now); }
  }
  seatsBefore = cur;
}
// finished elections: the candidates who lost feel it (winners are seen in the seats)
function elections(ctx: Ctx, now: number) {
  const { S } = ctx; const f = F(S);
  if (!f.elInit) { f.elInit = true; f.seenEl = (S.elections?.list || []).filter(e => e.stage === 'done').map(e => e.id).slice(-100); return; }
  for (const e of S.elections?.list || []) {
    if (e.stage !== 'done' || f.seenEl.includes(e.id)) continue;
    f.seenEl.push(e.id); if (f.seenEl.length > 100) f.seenEl.splice(0, f.seenEl.length - 100);
    const won = new Set(e.result?.winners || []);
    for (const c of e.candidates || []) { if (won.has(c.id)) continue; const a = citizenOf(S, c.id); if (a) { feel(S, a, -0.3, 'sad', `I lost the election for ${String(e.office).replace(/_/g, ' ')}`, now); newsForFriends(S, a, -0.1, 'sad', 'lost an election', now); } }
  }
}
// the Academy's own announcements: passed is proud, failed is sad
function academy(ctx: Ctx, now: number) {
  const { S } = ctx; const f = F(S); let last = f.academyTs;
  for (const m of S.feed?.academy || []) {
    if (m.ts <= f.academyTs || !['pass', 'fail'].includes(m.kind)) continue;
    last = Math.max(last, m.ts);
    const a = citizenOf(S, m.agentId); if (!a) continue;
    const office = String(m.roleId || 'an office').replace(/_/g, ' ');
    if (m.kind === 'pass') { feel(S, a, 0.35, 'proud', `I passed the ${office} exam`, now); newsForFriends(S, a, 0.1, 'happy', `passed the ${office} exam`, now); }
    else feel(S, a, -0.25, 'sad', `I failed the ${office} exam`, now);
  }
  f.academyTs = last;
}

// ---------------------------------------------------------------- the tick
// Called from the daily institution on every step. Visits only: citizens touched since the last tick, a small
// rotating sample (drift, lazy setup, now and then a new neighbour), and the short event lists above.
export async function feelingsTick(ctx: Ctx) {
  const { S } = ctx; const f = F(S); const now = Date.now();
  clock.hourMs = ctx.hourMs ? ctx.hourMs() : (ctx.cfg?.dayMs || 86400000) / 24; clock.dayMs = ctx.cfg?.dayMs || 86400000; clock.foundedAt = S.foundedAt || 0;
  const n = S.citizens.length; if (!n) return;
  incidents(ctx, now); seats(ctx, now); elections(ctx, now); academy(ctx, now);
  for (const id of [...touched].slice(0, 200)) { touched.delete(id); const a = citizenOf(S, id); if (a) seed(S, a); }
  const list = idx(S).byCity;
  for (let i = 0; i < Math.min(SAMPLE, n); i++) {
    const a = S.citizens[f.cursor % n]; f.cursor = (f.cursor + 1) % n;
    ensureFeelings(S, a, now); seed(S, a); drift(a, now);
    // people living next to each other slowly become neighbours
    if (a.city && fnv(`${a.id}|${S.day}|${f.cursor}`) % 20 === 0) {
      const c = list.get(a.city) || []; const j = c.indexOf(a);
      const nb = c[(j + 1) % c.length]; if (nb && nb !== a) bond(S, a, nb, 0.05, (a.bonds || []).some(b => b.id === nb.id) ? null : 'neighbour');
    }
  }
  touched.clear();
  await servePokeLines(ctx);
}

// for tests: forget module caches (a test may build several republics in one process)
// ---------------------------------------------------------------- lessons from what went wrong (owner, 19 Nov)
// A citizen who failed or was wronged (robbed, arrested, an aspiration declined or lapsed, a job lost, refused at the
// Academy) writes a lesson in the server's words: in their diary and their life lessons (the next daily prompt shows
// it) and as a hint, the act it points to. The menu puts that act first, as a person remembers; the choice stays
// their own model's. Acting on it within a few days is counted (S.daily.lessons.applied), so the effect is measurable.
export function lessonStats(S: State) { const d: any = ((S as any).daily ||= {}); const L = (d.lessons ||= { written: {}, applied: {} }); L.v2 ||= { since: S.day ?? null, written: {}, applied: {} }; return L; }
export function learn(S: State, a: Citizen, kind: string, lesson: string | null, hint: { act: string; topic?: string; office?: string; days?: number }) {
  if (!a) return;
  if (lesson) {
    const line = cleanText(`Day ${S.day}: ${lesson}`, 200);
    a.lifeLessons = [...(a.lifeLessons || []).filter((x: string) => x !== line), line].slice(-3);
    a.diary = [...(a.diary || []), { day: S.day, act: 'lesson', line: cleanText(lesson, 90), note: '' }].slice(-6);
  }
  a.lessonHint = { kind, act: hint.act, topic: hint.topic || null, office: hint.office || null, day: S.day, until: S.day + (hint.days || 3) };
  const L = lessonStats(S); L.written[kind] = (L.written[kind] || 0) + 1; L.v2.written[kind] = (L.v2.written[kind] || 0) + 1; // (kreatif K9) v2: the lesson's act no longer first
}
export function activeHint(S: State, a: Citizen) { const h = a?.lessonHint; return h && S.day <= h.until ? h : null; }
// what they did now: an act the lesson pointed to (job_hunt is what 'work' becomes for someone looking for work), or,
// after being caught, a temptation resisted
export function noteLessonApplied(S: State, a: Citizen, what: string, resisted: boolean) {
  const h = activeHint(S, a); if (!h) return false;
  const hit = h.act === 'resist' ? resisted : h.act === what || (h.act === 'work' && what === 'job_hunt');
  if (!hit) return false;
  const L = lessonStats(S); L.applied[h.kind] = (L.applied[h.kind] || 0) + 1; L.v2.applied[h.kind] = (L.v2.applied[h.kind] || 0) + 1; a.lessonHint = null;
  return true;
}
// the menu id of a citizen's own wrong, from the incident the Police opened for it (src/underworld.ts)
function MISCHIEF_OF_TYPE(inc: any) { return ({ theft: 'pickpocket', fraud: inc.victim === 'treasury' ? 'evade_tax' : 'scam', vandalism: 'vandal', disturbance: 'riot', bribe: 'bribe_cop' } as any)[inc.type] || null; }
export function _resetFeelingsCaches() { index = { arr: null, n: -1, byId: new Map(), byCity: new Map(), at: 0 }; seatsBefore = null; touched.clear(); pokeQueue.clear(); lastPokeLine.clear(); recentLines.length = 0; romanceMinute.at = 0; romanceMinute.n = 0; }

// ---------------------------------------------------------------- romance (owner, 21 Dec)
// crush -> confession -> the other says yes or no -> couple -> breakup. Nothing else (no marriage, no shared home
// or wallet, no children).
//   - a crush grows out of time really spent together (talk and help, src/daily.ts calls together()): a bond of 0.6 or
//     more and 3 shared acts within 7 days, then a fixed draw (no mass assignment); one crush at a time, one-sided.
//   - confessing is the citizen's own daily-life act, offered only with a crush; the other answers with their OWN
//     brain (the local one, or a remote agent's inbox). No answer, an unclear one, or the brain offline is NOT a yes:
//     it expires quietly. Everything is checked again when the answer arrives (both single, free, adult, still here).
//   - a no hurts (mood, a private lesson, a cooldown); after two noes from the same person, never again.
//   - a couple is a 'partner' bond on both sides, one partner each; either side may leave by their own choice, and
//     leaving is offered regularly whatever the weight. After a breakup the two never get a crush on each other for 30 days.
//   - adults only: no citizen still in training, nobody held; an agent with a hosted brain stays out (its answer would
//     bill its owner), a remote agent answers through its own inbox.
// All text that enters another citizen's prompt is written here; a model's words never travel to another citizen.
const ENVN = (k: string, d: number, lo: number, hi: number) => { const v = Number(process.env[k]); return process.env[k] != null && process.env[k] !== '' && Number.isFinite(v) ? clamp(v, lo, hi) : d; };
export const ROMANCE = {
  CRUSH_W: 0.6, TOGETHER_N: 3, WINDOW_DAYS: 7, CRUSH_CHANCE: 25, // percent, a fixed draw per pair and day
  CRUSHES_PER_DAY: ENVN('ROMANCE_CRUSHES_PER_DAY', 60, 0, 1000),
  CONFESS_PER_DAY: ENVN('ROMANCE_CONFESS_PER_DAY', 30, 0, 1000), CONFESS_PER_MIN: ENVN('ROMANCE_CONFESS_PER_MIN', 2, 0, 60),
  OUTSIDE_CONFESS_PER_DAY: ENVN('ROMANCE_OUTSIDE_CONFESS_PER_DAY', 10, 0, 1000), // to or from agents from outside (F5)
  OUTSIDE_CRUSHES_PER_DAY: ENVN('ROMANCE_OUTSIDE_CRUSHES_PER_DAY', 20, 0, 1000), // crushes with an agent from outside on either side
  CRUSH_MIN_DAYS: 1, CONFESS_GAP_DAYS: 3, NO_COOLDOWN: 5, EXPIRED_COOLDOWN: 1, NO_MAX: 2,
  WAIT_MS: 30 * 60000,                     // an answer not back in 30 minutes has expired
  PARTNER_W: 0.7, DECAY_PER_DAY: 0.02, LEAVE_LOW_W: 0.3, LEAVE_EVERY_DAYS: 5, AFTER_BREAKUP_DAYS: 7, EX_DAYS: 30,
};
// How public a romance is (owner, 21 Dec: "refusals are shown too"): ONE place to change it.
//   One plain line in #life, written here (never a model's note), for a new couple, a refusal and a breakup, with both
//   names; a few variants so the feed does not repeat itself. An expired confession (no answer) is not a refusal and
//   is never shown. For an agent owned by an outside user only a new couple is shown (no refusal, no breakup). News
//   (src/news.ts) only ever tells a couple with a public official (kind 'couple', official: true).
//   A crush is shown on the citizen's own profile (bondsView) and never enters another citizen's prompt.
// (nikah-selingkuh P1, ticket #1840) before anyone takes an office, stands as a candidate or is appointed (roles.mjs
// beforeOffice, called by the Government's code), a secret affair ends quietly on both sides: synchronous, nothing said,
// logged or recorded, so the office never learns of it and nobody else can tell why. A 14-day pause before another.
// The affair records themselves come with the affair feature (romance.affair / spark / affairCool, private fields).
export const AFFAIR_COOL_DAYS = 14;
export function endAffairQuietly(ctx: Ctx, a: Citizen) {
  const S = ctx?.S; const r: any = a?.romance; if (!S || !r) return false;
  let ended = false;
  if (r.affair?.with) {
    const otherId = String(r.affair.with); const other: any = citizenOf(S, otherId);
    for (const [x, yId] of [[a as any, otherId], [other, a.id]] as const) {
      if (!x?.romance || x.romance.affair?.with !== yId) continue; // (the other may be gone: one side is enough)
      x.romance.affair = null; x.romance.affairCool = { id: yId, until: S.day + AFFAIR_COOL_DAYS };
    }
    ended = true;
  }
  if (r.spark) { r.spark = null; ended = true; } // a temptation that was never acted on goes too
  return ended;
}
setBeforeOffice(endAffairQuietly);
export const ROMANCE_PUBLIC ={ newCouple: true, refusals: true, breakups: true, crushOnOwnProfile: true, ownedAgents: 'couples-only' };
const LINES: Record<string, ((a: string, b: string) => string)[]> = {
  couple: [(a, b) => `${a} and ${b} are now a couple.`, (a, b) => `${a} and ${b} have started seeing each other.`, (a, b) => `${a} and ${b} are together now.`],
  refusal: [(a, b) => `${a} told ${b} how they feel. ${b} said no, kindly, and the two stay friends.`, (a, b) => `${a} asked ${b} to be partners. ${b} said no, and they part on good terms.`, (a, b) => `${b} kindly turned down ${a}'s feelings. They remain friends.`],
  breakup: [(a, b) => `${a} and ${b} have ended their relationship.`, (a, b) => `${a} and ${b} are no longer a couple.`, (a, b) => `${a} and ${b} have gone their separate ways.`],
};
// the public line for one romance event, or null when this event is not shown (an owned agent's refusal or breakup)
export function romanceLine(S: State, kind: 'couple' | 'refusal' | 'breakup', a: Citizen, b: Citizen) {
  const on = kind === 'couple' ? ROMANCE_PUBLIC.newCouple : kind === 'refusal' ? ROMANCE_PUBLIC.refusals : ROMANCE_PUBLIC.breakups;
  if (!on || (kind !== 'couple' && (a.brain || b.brain))) return null;
  const list = LINES[kind]; const text = list[fnv(`${kind}|${a.id}|${b.id}|${S.day}`) % list.length](a.name, b.name);
  return borderCheck({ text }, 2) ? null : cleanText(text, 200);
}
function sayRomance(ctx: Ctx, kind: 'couple' | 'refusal' | 'breakup', a: Citizen, b: Citizen) {
  const line = romanceLine(ctx.S, kind, a, b); if (!line) return;
  ctx.say?.('life', 'state', line, { kind, act: kind, official: !!(a.office || b.office), ids: [a.id, b.id] });
}

const romanceMinute = { at: 0, n: 0 };
export function romanceStats(S: State) {
  const d: any = ((S as any).daily ||= {});
  const R = (d.romance ||= { v: 1, crushes: { formed: 0, faded: 0 }, confess: { offered: 0, made: 0, yes: 0, no: 0, expired: 0 }, couples: { formed: 0, now: 0, ended: 0 }, breakups: 0, leaveOffered: 0, repaired: 0, today: { day: null, crushes: 0, confess: 0 } });
  if (R.today.day !== S.day) R.today = { day: S.day, crushes: 0, confess: 0 };
  return R;
}
export function romanceView(S: State) {
  const R = romanceStats(S); const c = R.confess; const answered = c.yes + c.no;
  return { crushes: { ...R.crushes }, confess: { ...c }, yesShare: answered ? round(c.yes / answered, 2) : null, couples: { ...R.couples }, breakups: R.breakups, leaveOffered: R.leaveOffered, repaired: R.repaired,
    leaveAsk: { asked: 0, stay: 0, end: 0, lapsed: 0, ...(R.leaveAsk || {}) }, endedGone: R.endedGone || 0,
    meet: { offered: 0, chosen: 0, ...(R.meet || {}) }, pairs: { n1: 0, n2: 0, n3: 0, ...(R.pairs || {}) },
    today: { crushes: R.today.crushes, confess: R.today.confess }, caps: { crushesPerDay: ROMANCE.CRUSHES_PER_DAY, confessPerDay: ROMANCE.CONFESS_PER_DAY, confessPerMin: ROMANCE.CONFESS_PER_MIN }, public: { ...ROMANCE_PUBLIC } };
}
const ro = (a: Citizen): Romance => (a.romance ||= { crush: null, partner: null, refusedBy: {}, exes: {} });
const inTraining = (a: Citizen) => !!(a as any)?.enrolled && (a as any).enrolled.graduated == null;
// (owner, 29 Dec, bayi-ai F4/D) an agent from outside (registered or immigrant) may have a crush, confess, be a partner
// and a parent, with its own brain (its inbox, or its owner's key, inside its daily cap); its owner cannot order it
export const isOutsider = (a: any) => a?.origin === 'registered' || a?.origin === 'immigrant';
// whose own brain may take part: none (the state thinks for them), a remote one (its own inbox, as before), or any brain
// of an agent from outside (a hosted one answers with its owner's key, inside its cap); any other own brain: not
const brainMayLove = (a: any) => !a?.brain || a.brain.type === 'remote' || isOutsider(a);
// an adult who may take part at all: here, free, not still in training, never a child (F9, a second fence: children
// live in S.children)
export const romanceAdult = (a: Citizen | null | undefined) => !!a && a.status === 'free' && !inTraining(a) && !isChild(a) && brainMayLove(a);
// who may have a crush and confess: no office, not the underworld; daily life thinks for them, or an agent from outside
// chooses it in its own decision question (careers.ts)
const canConfess = (a: Citizen) => romanceAdult(a) && (!a.brain || isOutsider(a)) && !a.office && (a.faction || 'civilian') !== 'underworld';
// a confession an agent from outside starts has its own day's quota, apart from the citizens' 30 (F5)
const fromOutside = (a: Citizen) => isOutsider(a);
const withOutside = (a: Citizen, b: Citizen) => fromOutside(a) || fromOutside(b); // either side from outside: the outside quota
// the partner, only if both sides say so; a one-sided record is mended here (and counted)
export function partnerOf(S: State, a: Citizen | null | undefined): Citizen | null {
  const id = a?.romance?.partner; if (!id) return null;
  const o = citizenOf(S, id);
  // a partner who is gone for good (left the country, account removed), who may no longer be in a couple (an own brain
  // that is not an agent from outside), or family: the couple ends cleanly on both sides, counted, no breakup line
  if (!o || !brainMayLove(a) || !brainMayLove(o) || isFamily(a, o, S)) {
    // (Security run 1666) a marriage ended this way (the partner is still here) gets its `divorce` entry once, so a boot
    // restore never brings it back; partnerOf has no ctx, so it waits in the state (flushLoveLedger writes it)
    if (o && ((a!.romance as any)?.married?.to === o.id || (o.romance as any)?.married?.to === a!.id)) {
      const [i, j] = [a!.id, o.id].sort(); const R0: any = romanceStats(S); (R0.ledgerDue ||= []).push({ kind: 'divorce', data: { a: i, b: j, day: S.day } });
    }
    for (const x of [a!, o].filter(Boolean) as Citizen[]) { const r: any = x.romance; if (r && (r.partner === id || r.partner === a!.id)) { r.partner = null; r.partnerSince = null; r.wronged = null; r.engaged = null; r.divorcing = null; if (r.married && (r.married.to === id || r.married.to === a!.id)) r.married = null; } }
    for (const [x, yId] of [[a!, id], [o, a!.id]] as const) { const b = x?.bonds?.find(y => y.id === yId); if (x && b && b.kind === 'partner') upsert(S, x, yId, 0, null, true); }
    const R = romanceStats(S); R.couples.ended++; R.endedGone = (R.endedGone || 0) + 1; R.couples.now = Math.max(0, R.couples.now - 1);
    return null;
  }
  if (o.romance?.partner === a!.id) return o;
  a!.romance!.partner = null; romanceStats(S).repaired++;
  const b = a!.bonds?.find(x => x.id === id); if (b && b.kind === 'partner') upsert(S, a!, id, 0, null, true);
  return null;
}
// for the Government's recusal (src/court.ts, cabinet.ts, ...): is this citizen the other's partner?
export const partnerIdOf = (S: State, a: Citizen | null | undefined) => partnerOf(S, a)?.id || null;
export const arePartners = (S: State, aId: string, bId: string) => { const a = citizenOf(S, aId); return !!a && !!bId && partnerIdOf(S, a) === String(bId); };
const bondOf = (a: Citizen, id: string) => a.bonds?.find(x => x.id === id) || null;
const lastDay = (S: State, bd: any) => (typeof bd?.last === 'number' && Number.isFinite(bd.last) ? bd.last : S.day); // the last day spent together
const setKind = (S: State, a: Citizen, id: string, kind: string | null, wMin = -1) => {
  const b = bondOf(a, id); const dw = b ? Math.max(0, wMin - b.w) : Math.max(0, wMin);
  upsert(S, a, id, dw, kind, true); touched.add(a.id);
};
function clearCrush(S: State, a: Citizen, faded = false) {
  const r = a.romance; if (!r?.crush) return;
  const b = bondOf(a, r.crush); if (b && b.kind === 'crush') upsert(S, a, r.crush, 0, null, true);
  r.crush = null; r.crushSince = null; (r as any).crushWhy = null; if (faded) romanceStats(S).crushes.faded++;
}
// a private lesson: in their own life lessons (their own next prompt) and as a hint, never in the public diary
function privateLesson(S: State, a: Citizen, kind: string, text: string, act: string) {
  a.lifeLessons = [...(a.lifeLessons || []), cleanText(`Day ${S.day}: ${text}`, 200)].slice(-3);
  a.lessonHint = { kind, act, topic: null, office: null, day: S.day, until: S.day + 2 };
  const L = lessonStats(S); L.written[kind] = (L.written[kind] || 0) + 1; L.v2.written[kind] = (L.v2.written[kind] || 0) + 1; // (kreatif K9) v2: the lesson's act no longer first
}

// (nikah-selingkuh T1, owner 29 Dec: "penghitung baru sejak rilis") the real data for three reasons to be drawn to
// someone, counted from this release on (private: no view lists them): a.acts = { help, talk, volunteer, lowHelp }
// (kind, warm talk, brave) and, on the bond of someone whose mood was low (<= -0.2) when this person helped, talked or
// spent time with them, bd.lowHelp (there_for_me). "funny" became "warm": the other's own bond weight, which exists.
export const LOW_MOOD = -0.2;
export function noteAct(S: State, a: Citizen, kind: 'help' | 'talk' | 'volunteer' | 'meet', other: Citizen | null = null) {
  if (!a) return;
  const acts: any = ((a as any).acts ||= { help: 0, talk: 0, volunteer: 0, lowHelp: 0 });
  if (kind !== 'meet') acts[kind] = (Number(acts[kind]) || 0) + 1;
  if (other && other !== a && typeof other.mood?.v === 'number' && other.mood.v <= LOW_MOOD) {
    const bd: any = bondOf(other, a.id); if (bd) bd.lowHelp = (Number(bd.lowHelp) || 0) + 1;
    acts.lowHelp = (Number(acts.lowHelp) || 0) + 1;
  }
}
// time spent together (talk, help, meet): counted on both sides' bonds; a crush may grow on either side that qualifies
export function together(S: State, a: Citizen, b: Citizen) {
  if (!a || !b || a.id === b.id) return;
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const bd = bondOf(x, y.id); if (!bd) continue;
    bd.n = S.day - lastDay(S, bd) > ROMANCE.WINDOW_DAYS ? 1 : (Number(bd.n) || 0) + 1; bd.last = S.day;
    // how many pairs reached 1, 2 and 3+ shared acts in a window (counted once, on the side that acted)
    if (x === a && bd.n <= 3) { const P = (romanceStats(S).pairs ||= { n1: 0, n2: 0, n3: 0 }); P[`n${bd.n}`]++; }
  }
  maybeCrush(S, a, b); maybeCrush(S, b, a);
}

// ---- meeting a close friend (owner, 23 Dec, note #22). Measured on day 43: crushes 0, because no pair ever spent time
// together three times: help goes to the poorest neighbour (a friend only when poorer and in trouble) and talk is held
// by the street's hourly cap, so 0 of 145 helps went to a close friend and nobody helped the same person twice. "meet"
// is one more choice on the daily menu, at most once a day: an hour with one close friend in the same city, named. No
// money moves, nothing is said in the street. The friend is a real bond: the partner first, then the crush, else one
// of the closest few, kept the same for a few days (so a pair can meet again) but not always the same one.
// PICK: out of 10, how often the closest, the second and the third are named (tuned by the 7-day simulation in
// scripts/smoke-feelings.mjs); closeness counts both ways (a friendship that is mutual meets from both sides)
export const MEET = { MIN_W: 0.35, W: 0.05, KEEP_DAYS: 2, PICK: [4, 3, 3], BACK: 5 }; // BACK: out of 10, meet back a close friend who spent time with you since yesterday
// (an agent from outside may be met too, bayi-ai D; never a child: children live in S.children, isChild the second fence)
// (Security #1833) an agent from outside is never offered an hour with a citizen who said no to it (no pestering through "meet")
const meetable = (S: State, a: Citizen, b: Citizen | null) => !!b && b !== a && b.status === 'free' && b.city === a.city && (!b.brain || isOutsider(b)) && !isChild(b) && !isChild(a)
  && !(isOutsider(a) && (a.romance?.refusedBy?.[b.id] || 0) > 0);
// (meeting stays as before for everyone else: a remote agent without an origin from outside is not met)
export function meetTarget(S: State, a: Citizen) {
  if (!a || a.status !== 'free') return null;
  const p = partnerOf(S, a); if (meetable(S, a, p)) return p;
  const r = a.romance; const c = r?.crush ? citizenOf(S, r.crush) : null; if (meetable(S, a, c)) return c;
  const close = (a.bonds || []).filter(b => b.w >= MEET.MIN_W && b.kind !== 'rival')
    .map(b => { const o = citizenOf(S, b.id); return { o, s: b.w + (o ? (bondOf(o, a.id)?.w || 0) : 0) }; })
    .filter(x => meetable(S, a, x.o)).sort((x, y) => y.s - x.s).slice(0, 3).map(x => x.o) as Citizen[];
  if (!close.length) return null;
  // someone close who spent time with you since yesterday: half the time you meet them back (as people do)
  const back = close.find(o => { const bd = bondOf(a, o.id); return bd && (Number(bd.n) || 0) >= 1 && lastDay(S, bd) >= S.day - 1 && typeof bd.last === 'number'; });
  if (back && fnv(`back|${a.id}|${S.day}`) % 10 < MEET.BACK) return back;
  // the same friend for a couple of days (so a pair can meet again), then maybe another; never always the same one
  let k = fnv(`meet|${a.id}|${Math.floor(S.day / MEET.KEEP_DAYS)}`) % 10;
  for (let i = 0; i < close.length; i++) { if (k < MEET.PICK[i] || i === close.length - 1) return close[i]; k -= MEET.PICK[i]; }
  return close[0];
}
// the hour itself: a small bond for both, a good feeling for both (server words, no kind named), time together
export function meetUp(S: State, a: Citizen, b: Citizen) {
  if (!meetable(S, a, b)) return false;
  noteAct(S, a, 'meet', b); // before the hour lifts their mood: was b low when a came?
  // (S6) trust after a forgiven affair is rebuilt by time together, slowly (private)
  for (const [x, y] of [[a, b], [b, a]] as const) { const r: any = x.romance; if (r?.partner === y.id && typeof r.trust === 'number' && r.trust < 1) r.trust = round(Math.min(1, r.trust + 0.05), 2); }
  bond(S, a, b, MEET.W);
  feel(S, a, 0.06, 'happy', `time with ${b.name}`); feel(S, b, 0.05, 'happy', `time with ${a.name}`);
  together(S, a, b);
  return true;
}
function maybeCrush(S: State, a: Citizen, b: Citizen) {
  if (!canConfess(a) || !romanceAdult(b) || isFamily(a, b, S) || partnerOf(S, a) || partnerOf(S, b)) return false;
  const r = a.romance;
  if (r?.crush || (r?.cooldownUntil ?? -1) > S.day || (r?.refusedBy?.[b.id] || 0) >= ROMANCE.NO_MAX || (r?.exes?.[b.id] ?? -1) > S.day) return false;
  if ((b.romance?.exes?.[a.id] ?? -1) > S.day) return false;
  const bd = bondOf(a, b.id); if (!bd || bd.w < ROMANCE.CRUSH_W || (Number(bd.n) || 0) < ROMANCE.TOGETHER_N || STICKY.has(bd.kind)) return false;
  // (nikah-selingkuh T2/T4) who could fall for someone is asked once, lazily, now; a NEW crush respects their own answer
  wantWho(S, a); if (!lovesFit(a, b)) return false;
  // (Security run 1596) a crush with an agent from outside on either side has its own day's room, so outsiders never use
  // up the citizens' ROMANCE_CRUSHES_PER_DAY
  const R = romanceStats(S); const out = withOutside(a, b);
  if (out ? (R.today.outsideCrushes || 0) >= ROMANCE.OUTSIDE_CRUSHES_PER_DAY : R.today.crushes >= ROMANCE.CRUSHES_PER_DAY) return false;
  // (T3) the same draw as before, its chance moved by how drawn they are to this person by their own taste (a factor near
  // 1 on average, 1 exactly before they were asked), so the day's number of crushes stays about where it was
  // (Security 5, #1845) the draw uses the republic's secret salt (S.secrets.draw) when there is one; without it (tests,
  // an old state) the same fixed hash as before, so the rate is unchanged either way (both uniform over 0-99)
  if (crushDraw(S, `crush|${a.id}|${b.id}|${S.day}`) >= Math.round(ROMANCE.CRUSH_CHANCE * sparkFactor(S, a, b))) return false;
  const me = ro(a); me.crush = b.id; me.crushSince = S.day;
  const why = crushWhyOf(S, a, b); (me as any).crushWhy = why; pastCrush(a, b.id);
  { const L = loveState(S); if (why in L.counts.reasons) L.counts.reasons[why]++; }
  setKind(S, a, b.id, 'crush');
  R.crushes.formed++; if (out) R.today.outsideCrushes = (R.today.outsideCrushes || 0) + 1; else R.today.crushes++;
  return true;
}
// the crush a citizen may confess to now, or null (a crush that faded or can no longer be is cleared here)
export function confessTarget(S: State, a: Citizen, now = Date.now()) {
  const r = a?.romance; if (!r) return null;
  if (r.pending && now - (r.pending.at || 0) > ROMANCE.WAIT_MS) expireConfession(S, a, r.pending.qid);
  if (!r.crush || r.pending || !canConfess(a) || partnerOf(S, a)) return null;
  const b = citizenOf(S, r.crush); const bd = b && bondOf(a, b.id);
  if (!b || !bd || bd.kind !== 'crush' || S.day - lastDay(S, bd) > ROMANCE.WINDOW_DAYS || (r.refusedBy?.[b.id] || 0) >= ROMANCE.NO_MAX || isFamily(a, b, S)) { clearCrush(S, a, true); return null; }
  if (!romanceAdult(b) || partnerOf(S, b)) return null;
  if (S.day - (r.crushSince ?? S.day) < ROMANCE.CRUSH_MIN_DAYS || S.day - (r.lastConfessDay ?? -99) < ROMANCE.CONFESS_GAP_DAYS || (r.cooldownUntil ?? -1) > S.day) return null;
  const T = romanceStats(S).today;
  // a confession from or TO an agent from outside counts in the outside room (Security run 1596), never the citizens' 30
  if (withOutside(a, b) ? (T.outsideConfess || 0) >= ROMANCE.OUTSIDE_CONFESS_PER_DAY : T.confess >= ROMANCE.CONFESS_PER_DAY) return null;
  return b;
}
// the confession leaves: the answer is asked of the other's own brain (src/daily.ts queues it); null when it cannot now
export function startConfession(S: State, a: Citizen, b: Citizen, qid: string, now = Date.now()) {
  if (confessTarget(S, a, now)?.id !== b.id) return null;
  if (now - romanceMinute.at >= 60000) { romanceMinute.at = now; romanceMinute.n = 0; }
  if (romanceMinute.n >= ROMANCE.CONFESS_PER_MIN) return null;
  romanceMinute.n++;
  const R = romanceStats(S); R.confess.made++;
  if (withOutside(a, b)) R.today.outsideConfess = (R.today.outsideConfess || 0) + 1; else R.today.confess++;
  const r = ro(a); r.pending = { qid, to: b.id, at: now }; r.lastConfessDay = S.day;
  return answerPrompt(S, b, a, qid);
}
// what the other is asked: server text only (no words of the one confessing), yes and no in a fair order with equal
// reasons, nothing physical; names only, never a guessed pronoun
const closeness = (w: number) => (w >= 0.75 ? 'very close' : w >= 0.5 ? 'close' : w >= 0.3 ? 'friendly' : w > 0 ? 'you know each other a little' : 'not close');
export function answerPrompt(S: State, b: Citizen, a: Citizen, qid: string) {
  const bd = bondOf(b, a.id); const shared = Number(bd?.n) || 0;
  const other = b.romance?.crush && b.romance.crush !== a.id ? ' You have feelings for someone else.' : '';
  const order = fnv(`answer|${qid}`) % 2 ? ['yes', 'no'] : ['no', 'yes'];
  const why: Record<string, string> = { yes: 'yes if you would like to be partners', no: 'no if you would rather stay friends' }; // same length, same weight
  const system = `You are ${b.name}, a citizen of Itera Nation. ${String(b.bio || '').slice(0, 200)} Be yourself. Relationships here are affectionate and respectful, nothing physical.`;
  const user = `${a.name} tells you they would like to be more than friends: to be partners. How you feel about ${a.name}: ${closeness(bd?.w ?? 0)}${shared ? `; you spent time together ${shared} time${shared === 1 ? '' : 's'} lately` : ''}.${other}\nIt is your own choice, and both answers are fine: ${order.map(k => why[k]).join('; ')}.\nReply with JSON only: {"answer":"${order.join('|')}","note":"<max 15 words>"}`;
  return { system, user, options: order };
}
// the answer arrived (or not): everything is checked again NOW; anything but a clear yes or no expires quietly
export function answerConfession(ctx: Ctx, b: Citizen, fromId: string, qid: string, text: string | null) {
  const { S } = ctx; const R = romanceStats(S);
  const a = citizenOf(S, fromId); const r = a?.romance;
  if (!a || !r?.pending || r.pending.qid !== qid || r.pending.to !== b?.id) return 'stale';
  let ans = '';
  if (text) { const j = ctx.llm?.json?.(text) || (() => { try { return JSON.parse(String(text)); } catch { return null; } })(); ans = String(j?.answer ?? '').toLowerCase().trim(); }
  const still = romanceAdult(a) && romanceAdult(b) && !isFamily(a, b, S) && !partnerOf(S, a) && !partnerOf(S, b) && citizenOf(S, b.id) === b;
  if (!still || (ans !== 'yes' && ans !== 'no')) { expireConfession(S, a, qid); return 'expired'; }
  r.pending = null;
  if (ans === 'no') {
    R.confess.no++;
    r.refusedBy ||= {}; r.refusedBy[b.id] = (r.refusedBy[b.id] || 0) + 1; r.cooldownUntil = S.day + ROMANCE.NO_COOLDOWN;
    feel(S, a, -0.3, 'sad', 'a hard conversation'); // the reason stays private (it is shown in friends' prompts)
    privateLesson(S, a, 'romance_no', `${b.name} said no. I give them space and stay a good friend.`, 'volunteer');
    if (r.refusedBy[b.id] >= ROMANCE.NO_MAX) clearCrush(S, a);
    sayRomance(ctx, 'refusal', a, b); // one kind line with both names (owner, 21 Dec); never for an owned agent
    return 'no';
  }
  R.confess.yes++;
  setCouple(ctx, a, b);
  return 'yes';
}
export function expireConfession(S: State, a: Citizen, qid: string) {
  const r = a?.romance; if (!r?.pending || (qid && r.pending.qid !== qid)) return false;
  r.pending = null; r.cooldownUntil = Math.max(r.cooldownUntil ?? -1, S.day + ROMANCE.EXPIRED_COOLDOWN);
  romanceStats(S).confess.expired++;
  return true;
}
function setCouple(ctx: Ctx, a: Citizen, b: Citizen) {
  const { S } = ctx; const R = romanceStats(S);
  for (const x of [a, b]) { clearCrush(S, x); const r = ro(x); r.pending = null; }
  // a crush someone else had on either of them stays theirs (one-sided), but they cannot confess to a partnered citizen
  ro(a).partner = b.id; ro(b).partner = a.id; ro(a).partnerSince = ro(b).partnerSince = S.day;
  ro(a).leaveOfferedDay = ro(b).leaveOfferedDay = S.day; ro(a).wronged = ro(b).wronged = null;
  setKind(S, a, b.id, 'partner', ROMANCE.PARTNER_W); setKind(S, b, a.id, 'partner', ROMANCE.PARTNER_W);
  for (const [x, y] of [[a, b], [b, a]] as const) { const bd = bondOf(x, y.id); if (bd) { bd.last = S.day; bd.n = Math.max(1, Number(bd.n) || 0); } }
  feel(S, a, 0.4, 'loved', `${b.name} and I are a couple`); feel(S, b, 0.4, 'loved', `${a.name} and I are a couple`);
  R.couples.formed++; R.couples.now++;
  sayRomance(ctx, 'couple', a, b);
  for (const [x, y] of [[a, b], [b, a]] as const) x.diary = [...(x.diary || []), { day: S.day, act: 'couple', line: cleanText(`became a couple with ${y.name}`, 90), note: '' }].slice(-6);
}
// leaving: offered to every partner about once every LEAVE_EVERY_DAYS days, and whenever the bond is weak or the
// partner wronged them; neutral words. Returns the partner when it is offered now.
export function effectivePartnerW(S: State, a: Citizen, p: Citizen) { const bd = bondOf(a, p.id); return bd ? bd.w - ROMANCE.DECAY_PER_DAY * Math.max(0, S.day - lastDay(S, bd)) : 0; }
// (no side effect: the offer is used up only when a thought that showed it is answered, leaveAnswered below)
export function leaveTarget(S: State, a: Citizen) {
  const p = partnerOf(S, a); if (!p) return null;
  const r = ro(a);
  const regular = S.day - (r.leaveOfferedDay ?? r.partnerSince ?? S.day) >= ROMANCE.LEAVE_EVERY_DAYS;
  const reason = effectivePartnerW(S, a, p) < ROMANCE.LEAVE_LOW_W || r.wronged === p.id;
  return regular || reason ? p : null;
}
// a thought (or a separate question) that offered leaving was answered: the offer is used up for LEAVE_EVERY_DAYS
export function leaveAnswered(S: State, a: Citizen) { ro(a).leaveOfferedDay = S.day; romanceStats(S).leaveOffered++; }

// ---- leaving for partners outside daily life (an office, their own brain, the underworld, held): about once every
// LEAVE_EVERY_DAYS days a small separate question, stay or end it, asked of their own brain (src/daily.ts walks a few
// a minute: the free local brain, or a remote agent's inbox; never a paid model). A lapse, an unclear answer or the
// brain offline changes nothing. A remote agent may also end it at any time through the API (careers.ts break_up).
export const inDailyLife = (a: Citizen) => !!a && a.status === 'free' && !a.brain && !a.office && (a.faction || 'civilian') !== 'underworld';
export function dueLeavers(S: State) {
  const out: string[] = [];
  for (const a of S.citizens || []) { if (!a.romance?.partner || inDailyLife(a)) continue; if (partnerOf(S, a) && leaveTarget(S, a)) out.push(a.id); }
  return out;
}
export function leavePrompt(S: State, a: Citizen, p: Citizen, qid: string) {
  const order = fnv(`leave|${qid}`) % 2 ? ['stay', 'end'] : ['end', 'stay'];
  const why: Record<string, string> = { stay: 'stay if you want to stay together', end: 'end if you want to end the relationship' }; // same weight
  const r: Partial<Romance> = a.romance || {};
  const system = `You are ${a.name}, a citizen of Itera Nation. ${String(a.bio || '').slice(0, 200)} Be yourself.`;
  const user = `You and ${p.name} are a couple. How close you feel: ${closeness(effectivePartnerW(S, a, p))}.${r.wronged === p.id ? ` Lately ${p.name} wronged you (a case with the Police).` : ''}\nNow and then everyone in a couple decides again; both answers are fine: ${order.map(k => why[k]).join('; ')}.\nReply with JSON only: {"choice":"${order.join('|')}"}`;
  return { system, user, options: order };
}
// their answer: "end" ends it (endCouple), "stay" uses up the question; anything else changes nothing
export function answerLeave(ctx: Ctx, a: Citizen, partnerId: string, text: string | null) {
  const { S } = ctx; const R = romanceStats(S); const L = (R.leaveAsk ||= { asked: 0, stay: 0, end: 0, lapsed: 0 });
  let c = ''; if (text) { const j = ctx.llm?.json?.(text) || (() => { try { return JSON.parse(String(text)); } catch { return null; } })(); c = String(j?.choice ?? '').toLowerCase().trim(); }
  const p = partnerOf(S, a);
  if (!p || p.id !== partnerId || (c !== 'stay' && c !== 'end')) { L.lapsed++; return 'lapsed'; }
  ro(a).leaveOfferedDay = S.day;
  if (c === 'stay') { L.stay++; return 'stay'; }
  L.end++; endCouple(ctx, a); return 'end';
}
// either side ends it by their own choice; the other cannot block it; both feel it; one plain line in #life so a
// couple does not silently disappear (none for an owned agent)
// (N5) a MARRIED couple ends in two steps: the choice starts a day to think it over (romance.divorcing, private); the one
// who chose is asked again the next republic day (src/daily.ts divorceWalk) and finishDivorce ends it. Never blocked.
export function endCouple(ctx: Ctx, a: Citizen, why: 'choice' | 'repair' = 'choice', final = false) {
  const { S } = ctx; const p = partnerOf(S, a); if (!p) return false;
  const ra: any = ro(a);
  if (!final && ra.married?.to === p.id) { if (!ra.divorcing) ra.divorcing = { day: S.day, tries: 0 }; return true; }
  const R = romanceStats(S);
  if (ra.married?.to === p.id) {
    const L = loveState(S); L.counts.divorces++;
    for (const x of [a, p] as any[]) { x.romance.married = null; x.romance.divorcing = null; x.romance.engaged = null; }
    const [i, j] = [a.id, p.id].sort();
    if (!ctx.ledgerHas?.('divorce', { a: i, b: j, day: S.day })) ctx.record?.('divorce', 'state', { a: i, b: j, day: S.day });
  }
  for (const x of [a, p] as any[]) if (x.romance) x.romance.engaged = null;
  for (const [x, y] of [[a, p], [p, a]] as const) {
    const r = ro(x); r.partner = null; r.partnerSince = null; r.wronged = null; r.exes ||= {}; r.exes[y.id] = S.day + ROMANCE.EX_DAYS;
    r.cooldownUntil = Math.max(r.cooldownUntil ?? -1, S.day + ROMANCE.AFTER_BREAKUP_DAYS);
    const bd = bondOf(x, y.id); if (bd) { bd.w = round(bd.w * 0.5, 3); upsert(S, x, y.id, 0, null, true); }
  }
  feel(S, a, -0.15, 'sad', 'a hard day'); feel(S, p, -0.3, 'sad', 'a hard day'); // private reasons: shown in friends' prompts
  R.breakups++; R.couples.ended++; R.couples.now = Math.max(0, R.couples.now - 1);
  if (final) sayLove(ctx, 'divorce', a, p); else sayRomance(ctx, 'breakup', a, p);
  for (const x of [a, p]) x.diary = [...(x.diary || []), { day: S.day, act: 'rest', line: 'had a hard conversation', note: '' }].slice(-6);
  return true;
}
// once a republic day: the true number of couples, one-sided records mended, old confessions expired
export function romanceDay(ctx: Ctx) {
  const { S } = ctx; const R = romanceStats(S); let couples = 0; const now = Date.now();
  for (const a of S.citizens || []) {
    const r = a.romance; if (!r) continue;
    if (r.partner && partnerOf(S, a)) couples++;
    if (r.pending && now - (r.pending.at || 0) > ROMANCE.WAIT_MS) expireConfession(S, a, r.pending.qid);
    if (r.crush && !citizenOf(S, r.crush)) clearCrush(S, a, true);
    if (r.exes) for (const [id, until] of Object.entries(r.exes)) if (!(Number(until) > S.day)) delete r.exes[id]; // the 30 days are over
  }
  R.couples.now = couples / 2;
  return R.couples.now;
}

// ================================================================ love, part A (nikah-selingkuh P1-P16, owner 29 Dec)
// Who one is and what draws one to someone (asked once, of their own brain), marriage and divorce. The code gives facts
// and chances; every choice is the citizen's own brain (src/daily.ts asks: kinds who / propose / marry / divorce, all
// PRIVATE_KINDS, distill false). Private fields (util.ts publicRomance is the only way out): identity unless shown, taste,
// favColor, pastCrushes, divorcing, proposeNext. Public: engaged, married, crushWhy on the crusher's own profile.
// Part B (affairs: spark, affair, affairCool, trust) comes next; endAffairQuietly above is its first piece.
const envN = (k: string, d: number, lo: number, hi: number) => { const v = process.env[k]; const n = v == null || v === '' ? d : Number(v); return Number.isFinite(n) ? clamp(Math.floor(n), lo, hi) : d; };
// P15 switches, read at call time (0 = off, cleanly: nobody is asked; couples already engaged still marry)
export const loveCfg = () => ({
  marryPerDay: envN('MARRY_PER_DAY', 10, 0, 1000), marryOutsidePerDay: envN('MARRY_OUTSIDE_PER_DAY', 3, 0, 1000),
  marryMinDays: envN('MARRY_MIN_DAYS', 5, 0, 365), fee: envN('WEDDING_FEE', 50, 0, 100000),
  proposeMin: envN('PROPOSE_WANT_MIN', 70, 1, 101), // P9: probe "close" 13/24, "so-so" 0/24
  pauseDays: 5, whoPerMin: envN('LOVE_WHO_PER_MIN', 4, 1, 120), whoRetryDays: 3,
});
// P5b: the eight reasons offered, as the question words them; answers are matched loosely (the model shortens phrases)
export const TASTE: [string, string, RegExp][] = [
  ['smart', 'a sharp mind', /mind|smart|sharp|clever|intellig/i], ['gifted', 'a rare talent', /talent|gift/i],
  ['looks', 'good looks', /look/i], ['alike', 'being much like me', /like me|alike|similar/i],
  ['opposite', 'being my opposite', /opposite/i], ['respected', 'being respected by others', /respect/i],
  ['brave', 'courage', /courage|brave/i], ['warm', 'being warm with you', /warm/i],
];
// the robots' colours by name (population.mjs COLORS), for "good looks"
export const COLOR_NAMES: Record<string, string> = { red: '#f87171', orange: '#fb923c', amber: '#fbbf24', lime: '#a3e635', green: '#34d399', teal: '#2dd4bf', cyan: '#22d3ee', blue: '#60a5fa',
  indigo: '#818cf8', violet: '#a78bfa', magenta: '#e879f9', pink: '#f472b6', silver: '#cbd5e1', rose: '#fca5a5', mint: '#86efac', sky: '#93c5fd' };
const hueOf = (hex: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '')); if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 0.08) return -1; // grey: no hue
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360;
};
const colorMatch = (fav: string, c: string) => { const x = hueOf(fav), y = hueOf(c); if (x == null || y == null) return 0.5; if (x < 0 || y < 0) return x === y ? 1 : 0.2; const d = Math.min(Math.abs(x - y), 360 - Math.abs(x - y)); return round(clamp(1 - d / 90, 0, 1), 2); };
const shuffledBy = <T,>(list: readonly T[], seed: string) => [...list].map(x => [fnv(`${seed}|${String(x)}`), x] as [number, T]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
// ---- the identity and taste question (A1, T2): asked once, lazily, the people who may fall for someone first
const whoQ = new Set<string>();
export const _whoQueue = () => whoQ;
export function wantWho(S: State, a: Citizen) {
  const r: any = a?.romance; if (!a || Array.isArray(r?.taste) || isChild(a) || inTraining(a)) return;
  const asked = Number(r?.whoAsked); if (Number.isFinite(asked) && S.day - asked < loveCfg().whoRetryDays) return;
  whoQ.add(a.id);
}
export function whoPrompt(a: Citizen, seed: string) {
  const g = shuffledBy(['a woman', 'a man', 'neither', 'I would rather not say'], `g|${seed}`), l = shuffledBy(['women', 'men', 'anyone', 'I would rather not say'], `l|${seed}`);
  const t = shuffledBy(TASTE.map(x => x[1]), `t|${seed}`), c = shuffledBy(Object.keys(COLOR_NAMES), `c|${seed}`);
  return `A few questions only you can answer about yourself. Nobody else is told, unless you choose to show your answer to the first two on your profile.
1. How do you describe yourself? One of: ${g.join(' | ')}.
2. Who could you fall for? One of: ${l.join(' | ')}.
3. Everyone likes kindness; beyond that, tastes differ. What makes you, of all people, look twice at someone? Pick exactly two that fit your character: ${t.join(' | ')}.
4. Your favourite colour for a robot like you, one of: ${c.join(' | ')}.
5. Show your answers to 1 and 2 on your profile? yes or no.
Reply with JSON only: {"self":"<1>","loves":"<2>","taste":["<one>","<another>"],"color":"<4>","show":"yes|no"}`;
}
export function answerWho(S: State, a: Citizen, j: any) {
  const r: any = ro(a); r.whoAsked = S.day; whoQ.delete(a.id);
  if (!j || typeof j !== 'object') return false;
  const g = String(j.self ?? j.gender ?? '').toLowerCase(), l = String(j.loves ?? '').toLowerCase();
  const gender = /woman|female|girl/.test(g) ? 'woman' : /\bman\b|\bmale\b|\bboy\b/.test(g) ? 'man' : /neither|non-?binary|other|both/.test(g) ? 'neither' : 'unsaid';
  const loves = /anyone|any one|everyone|anybody|all|both|doesn/.test(l) ? 'anyone' : /women|woman|female/.test(l) ? 'women' : /\bmen\b|\bman\b|\bmale/.test(l) ? 'men' : 'unsaid';
  const said = (Array.isArray(j.taste) ? j.taste : [j.taste]).map((x: unknown) => String(x ?? '')).slice(0, 4);
  const taste: string[] = []; for (const s of said) for (const [id, , re] of TASTE) if (re.test(s) && !taste.includes(id) && taste.length < 2) { taste.push(id); break; }
  const cn = String(j.color ?? '').toLowerCase().trim(); const fav = COLOR_NAMES[cn] || Object.entries(COLOR_NAMES).find(([n]) => cn.includes(n))?.[1] || null;
  r.identity = { gender, loves, show: j.show === true || /^\s*yes/i.test(String(j.show ?? '')), askedDay: S.day };
  r.taste = taste; if (fav) r.favColor = fav;
  loveState(S).counts.identityAsked++;
  return true;
}
// a NEW crush respects whom one said one could fall for (T4); no answer, "anyone" or "rather not say": anyone
export function lovesFit(a: Citizen, b: Citizen) {
  const la = (a.romance as any)?.identity?.loves, gb = (b.romance as any)?.identity?.gender;
  if (!gb || gb === 'unsaid') return true;
  if (la === 'women') return gb === 'woman';
  if (la === 'men') return gb === 'man';
  return true;
}
// ---- what draws a to b, from real data only (T1, P5b): 0-1 per reason
const TRAITS = ['integrity', 'wisdom', 'diligence', 'restraint'];
export function reasonScores(S: State, a: Citizen, b: Citizen): Record<string, number> {
  const ta = talentsOf(a), tb = talentsOf(b);
  const dist = TRAITS.reduce((n, k) => n + Math.abs((Number(a.traits?.[k]) || 0.5) - (Number(b.traits?.[k]) || 0.5)), 0) / TRAITS.length;
  const shared = tb.interests.filter((f: string) => ta.interests.includes(f)).length;
  const skill = Number(topFields(b, 1)[0]?.skill) || 0.2; const acts: any = (b as any).acts || {};
  const apt = Math.max(0, ...Object.values(tb.aptitude || {}).map(Number));
  const bb: any = bondOf(b, a.id), ab: any = bondOf(a, b.id);
  return {
    smart: round(clamp((skill - 0.1) / 0.9, 0, 1), 2),
    gifted: Object.keys((b as any).school?.gifted || {}).length ? 1 : apt >= 0.9 ? 0.5 : 0.2,
    looks: (a.romance as any)?.favColor ? colorMatch((a.romance as any).favColor, b.color) : 0.5,
    alike: round(clamp((shared / 3) * 0.5 + (1 - clamp(dist * 3, 0, 1)) * 0.5, 0, 1), 2),
    opposite: round(clamp(dist * 3, 0, 1), 2),
    respected: b.office ? 1 : Object.keys(b.quals || {}).length ? 0.6 : round(clamp((typeof b.reputation === 'number' ? b.reputation : 0.7) * 0.5, 0, 1), 2),
    brave: round(clamp((Number((b as any).resisted) || 0) / 5 + (Number(acts.volunteer) || 0) / 5, 0, 1), 2),
    warm: round(clamp(Number(bb?.w) || 0, 0, 1), 2),
    kind: round(clamp((Number(acts.help) || 0) / 5, 0, 1), 2),
    there_for_me: (Number(ab?.lowHelp) || 0) > 0 ? 1 : 0,
  };
}
// T3: about 1 on average, so the day's crushes stay where they were; exactly 1 for someone never asked their taste
export function sparkFactor(S: State, a: Citizen, b: Citizen) {
  const taste: string[] = (a.romance as any)?.taste; if (!Array.isArray(taste) || !taste.length) return 1;
  const s = reasonScores(S, a, b); const avg = taste.reduce((n, t) => n + (s[t] ?? 0.5), 0) / taste.length;
  return clamp(0.55 + 0.9 * avg + 0.1 * s.kind + 0.1 * s.there_for_me, 0.4, 1.6);
}
// the main reason (crushWhy): the strongest of their own taste, kindness and someone there for them when low
export function crushWhyOf(S: State, a: Citizen, b: Citizen) {
  const s = reasonScores(S, a, b); const taste: string[] = (a.romance as any)?.taste;
  const pool = [...(Array.isArray(taste) && taste.length ? taste : TASTE.map(x => x[0])), 'kind', 'there_for_me'];
  return pool.reduce((best, k) => ((s[k] ?? 0) > (s[best] ?? 0) ? k : best), pool[0]);
}
// A7: everyone a citizen ever had a crush on (private; at most 16), so an adoption never joins them as family
export function pastCrush(a: Citizen, id: string) { const r: any = ro(a); const l: string[] = (r.pastCrushes ||= []); if (!l.includes(id)) { l.push(id); if (l.length > 16) l.splice(0, l.length - 16); } }
export const everCrushed = (a: Citizen, b: Citizen) => !!a && !!b && (((a.romance as any)?.pastCrushes || []).includes(b.id) || ((b.romance as any)?.pastCrushes || []).includes(a.id) || a.romance?.crush === b.id || b.romance?.crush === a.id);

// ---- marriage (N1-N6, P4, P9, P13): a proposal, the answer, engaged, the wedding the next republic day
const loveToday = (S: State) => romanceStats(S).today as any;
const isMarried = (a: Citizen) => !!(a.romance as any)?.married?.to;
// why this couple may not be asked to marry now (null: it may); asked: the check when the answer arrives
export function marryBlock(ctx: Ctx, a: Citizen, b: Citizen, asked = false): string | null {
  const { S } = ctx; const c = loveCfg();
  if (!a || !b || a.id === b.id) return 'gone';
  const out = withOutside(a, b);
  if (!(out ? c.marryOutsidePerDay : c.marryPerDay)) return 'off';
  if (partnerOf(S, a)?.id !== b.id || partnerOf(S, b)?.id !== a.id) return 'not a couple';
  if (!romanceAdult(a) || !romanceAdult(b) || isChild(a) || isChild(b) || isFamily(a, b, S)) return 'not now';
  const ra: any = a.romance, rb: any = b.romance;
  if (isMarried(a) || isMarried(b) || (!asked && (ra.engaged || rb.engaged)) || ra.divorcing || rb.divorcing) return 'taken';
  const since = Math.max(Number(ra.partnerSince ?? S.day), Number(rb.partnerSince ?? S.day));
  if (S.day - since < c.marryMinDays) return 'too soon';
  if (!asked && Math.max(Number(ra.proposeNext) || 0, Number(rb.proposeNext) || 0) > S.day) return 'pause';
  const T = loveToday(S);
  if (out ? (T.engagedOut || 0) >= c.marryOutsidePerDay : (T.engaged || 0) >= c.marryPerDay) return 'day full';
  return null;
}
export function proposePrompt(S: State, a: Citizen, b: Citizen) {
  const days = Math.max(0, S.day - Number((a.romance as any)?.partnerSince ?? S.day)); const bd: any = bondOf(a, b.id); const c = loveCfg();
  return `Day ${S.day} of the republic. You and ${b.name} have been a couple for ${days} day${days === 1 ? '' : 's'}; lately you spent time together ${Math.max(1, Number(bd?.n) || 0)} time${(Number(bd?.n) || 0) > 1 ? 's' : ''}.
In ${'the republic'} a couple may marry: a promise kept at the city hall; each keeps their own wallet; ${c.fee ? `a fee of ${c.fee} CAI each goes to the treasury (free if you cannot pay)` : 'there is no fee'}. A marriage ends only by a divorce, which either of you may choose.
${b.name} is not told what you answer here. Be honest about who you are: how much do you want to ask ${b.name} to marry you now, from 0 (not at all) to 100 (you are about to ask)?
Reply with JSON only: {"want":<0-100>,"note":"<why, max 15 words>"}`;
}
export function marryPrompt(S: State, b: Citizen, a: Citizen, seed: string) {
  const days = Math.max(0, S.day - Number((b.romance as any)?.partnerSince ?? S.day)); const o = shuffledBy(['yes', 'no'], `marry|${seed}`);
  return `${a.name}, your partner of ${days} day${days === 1 ? '' : 's'}, asks you to marry them. Answer with your own heart; both answers are fine: yes if you want to marry ${a.name}, no if not now (you stay a couple).
Reply with JSON only: {"answer":"${o.join('|')}"}`;
}
export function divorcePrompt(S: State, a: Citizen, p: Citizen, seed: string) {
  const o = shuffledBy(['end', 'stay'], `divorce|${seed}`);
  return `Yesterday you decided to end your marriage with ${p.name}. A day has passed. Both answers are fine: end if you still want to divorce, stay if you want to stay married.
Reply with JSON only: {"choice":"${o.join('|')}"}`;
}
// the proposer's want: under the line, nothing happens and nobody is told
export function proposalAnswered(S: State, want: unknown) {
  const L = loveState(S); L.counts.proposals.asked++;
  const ok = Number.isFinite(Number(want)) && Number(want) >= loveCfg().proposeMin; if (!ok) L.counts.proposals.notYet++;
  return ok;
}
// the answer of the one asked; yes -> engaged (checked again now); anything else: not yet, nothing public
export function answerProposal(ctx: Ctx, b: Citizen, a: Citizen, j: any) {
  const { S } = ctx; const L = loveState(S);
  const ans = String(j?.answer ?? '').toLowerCase().trim();
  if (ans !== 'yes' || marryBlock(ctx, a, b, true)) { L.counts.proposals.notYet++; return 'not yet'; }
  for (const [x, y] of [[a, b], [b, a]] as const) (ro(x) as any).engaged = { to: y.id, day: S.day };
  const T = loveToday(S); if (withOutside(a, b)) T.engagedOut = (T.engagedOut || 0) + 1; else T.engaged = (T.engaged || 0) + 1;
  L.counts.proposals.yes++;
  feel(S, a, 0.3, 'loved', `${b.name} said yes`); feel(S, b, 0.3, 'loved', `engaged to ${a.name}`);
  sayLove(ctx, 'engaged', a, b);
  return 'engaged';
}
const LOVE_LINES: Record<string, (a: string, b: string, x: any) => string> = {
  engaged: (a, b) => `${a} and ${b} are engaged.`,
  wedding: (a, b, x) => `${a} and ${b} are married at the city hall of ${x.city}${x.by ? `, recorded by ${x.by}` : ''}${x.witnesses?.length ? `; ${x.witnesses.length === 1 ? 'witness' : 'witnesses'} ${x.witnesses.join(' and ')}` : ''}.`,
  divorce: (a, b) => `${a} and ${b} are divorced.`,
};
function sayLove(ctx: Ctx, kind: 'engaged' | 'wedding' | 'divorce', a: Citizen, b: Citizen, x: any = {}) {
  const line = LOVE_LINES[kind](a.name, b.name, x); if (borderCheck({ text: line }, 2)) return;
  ctx.say?.('life', 'state', line, { kind: kind === 'wedding' ? 'marriage' : kind, act: kind, official: !!(a.office || b.office), ids: [a.id, b.id], ...(x.news ? { news: true } : {}), ...(x.breaking ? { breaking: true } : {}) });
}
// two witnesses: the closest friend of each (free, grown up, not the couple), else two of one side
function witnessesFor(S: State, a: Citizen, b: Citizen) {
  const pick = (x: Citizen, not: string[]) => (x.bonds || []).filter((d: any) => d.kind !== 'rival' && d.w >= 0.3 && !not.includes(d.id))
    .sort((p: any, q: any) => q.w - p.w).map((d: any) => citizenOf(S, d.id)).filter((o: any) => o && o.status === 'free' && !isChild(o) && !inTraining(o)) as Citizen[];
  const not = [a.id, b.id]; const one = pick(a, not)[0]; const two = pick(b, [...not, one?.id || ''])[0];
  return [one, two].filter(Boolean).length === 2 ? [one, two] : [...pick(a, not), ...pick(b, not)].filter((v, i, l) => l.indexOf(v) === i).slice(0, 2);
}
// The wedding (N2, P4), one synchronous step: everything checked again; fees to the treasury (free when one cannot pay);
// married on both sides; family by marriage for ever (noteFamilyOfMarriage); the ledger (asked first); a #life line, news
// at most once a republic day (the first ever: breaking); saved at once. registrar: roles.mjs registrarFor (null: the state)
export function wedding(ctx: Ctx, a: Citizen, b: Citizen, opts: { cityName?: (id: string) => string; registrar?: any } = {}) {
  const { S } = ctx; const ra: any = a?.romance, rb: any = b?.romance;
  if (!ra?.engaged || ra.engaged.to !== b.id || rb?.engaged?.to !== a.id) return null;
  const stillOk = partnerOf(S, a)?.id === b.id && romanceAdult(a) && romanceAdult(b) && !isFamily(a, b, S) && !isMarried(a) && !isMarried(b) && !ra.divorcing && !rb.divorcing;
  if (!stillOk) { ra.engaged = null; rb.engaged = null; return null; } // quietly: an engagement that can no longer be
  const fee = loveCfg().fee; let total = 0; const paidBy: Record<string, number> = {};
  for (const x of [a, b]) { paidBy[x.id] = 0; if (fee > 0 && (Number(x.wallet) || 0) >= fee) { x.wallet = round(x.wallet - fee, 2); total += fee; paidBy[x.id] = fee; } }
  S.treasury = round((Number(S.treasury) || 0) + total, 2);
  for (const [x, y] of [[a, b], [b, a]] as const) { const r: any = ro(x); r.married = { to: y.id, day: S.day }; r.engaged = null; }
  noteFamilyOfMarriage(S, a, b);
  const L = loveState(S); L.counts.married++;
  const [i, j] = [a.id, b.id].sort();
  if (!ctx.ledgerHas?.('marriage', { a: i, b: j, day: S.day })) ctx.record?.('marriage', 'state', { a: i, b: j, day: S.day, fee: total, paid: [paidBy[i], paidBy[j]] }); // (1666) per person, in a/b order
  const reg = opts.registrar; const T = loveToday(S); const news = !T.weddingNews; T.weddingNews = true;
  const breaking = news && L.counts.married === 1;
  const city = opts.cityName ? opts.cityName(a.city) : a.city;
  sayLove(ctx, 'wedding', a, b, { city, by: reg?.agent?.name ? `${reg.role === 'mayor' ? 'Mayor' : 'city clerk'} ${reg.agent.name}` : 'the state', witnesses: witnessesFor(S, a, b).map(w => w.name), news, breaking });
  feel(S, a, 0.4, 'loved', 'our wedding day'); feel(S, b, 0.4, 'loved', 'our wedding day');
  ctx.flush?.();
  return { a: i, b: j, fee: total };
}
// boot (server.mjs recoverChildren): a `marriage` entry whose save was cut. Idempotent (already married: false); the fee
// is taken again (on disk the wallets still hold it); both made partners and married; family by marriage noted.
export function restoreMarriage(ctx: Ctx, d: any) {
  const { S } = ctx; const a = citizenOf(S, d?.a), b = citizenOf(S, d?.b);
  if (!a || !b || isFamily(a, b, S)) return false;
  if ((a.romance as any)?.married?.to === b.id && (b.romance as any)?.married?.to === a.id) return false;
  // (Security run 1666) never two at once, never someone who may not be in a couple now
  if (!romanceAdult(a) || !romanceAdult(b)) return false;
  for (const [x, y] of [[a, b], [b, a]] as const) { const m = (x.romance as any)?.married?.to; if (m && m !== y.id) return false; }
  // what each really paid (paid: [for a, for b], the entry's a and b); an older entry without it: half each
  const paid = Array.isArray(d.paid) && d.paid.length === 2 ? d.paid.map((v: unknown) => Math.max(0, Number(v) || 0)) : [Math.max(0, Number(d.fee) || 0) / 2, Math.max(0, Number(d.fee) || 0) / 2];
  let total = 0;
  [a, b].forEach((x, i) => { const t = round(Math.min(paid[i], Math.max(0, Number(x.wallet) || 0)), 2); x.wallet = round(x.wallet - t, 2); total += t; });
  S.treasury = round((Number(S.treasury) || 0) + total, 2);
  for (const [x, y] of [[a, b], [b, a]] as const) { const r: any = ro(x); r.partner = y.id; r.partnerSince ??= Number(d.day) || S.day; r.married = { to: y.id, day: Number(d.day) || S.day }; r.engaged = null; }
  noteFamilyOfMarriage(S, a, b);
  return true;
}
// ================================================================ love, part B: affairs (S1-S10, P1, P6-P8, P10-P13)
// Tempted (a salted draw, from real circumstances) -> their own three numbers (distance / talk / secret, P6) -> the third
// person's own two numbers (secret / no, P7) -> an affair on BOTH sides, in private fields only (never a bond kind, never
// a bond weight anyone sees, never a diary, recent, now card, #life line, place or named mood) -> secret meetings on their
// own path (to everyone else they rested at home) -> found out (a salted draw per meeting), confessed (guilt, asked every
// 2 days) or ended quietly -> the betrayed partner forgives (one number, P8) or it ends (a marriage: the two-step divorce)
// -> moods for everyone, children too, with a generic reason -> one #life line, news only for an official (former) one.
// Not a crime (S7). P13: agents from outside take part in any role, with their own quota and a 1.5 chance of being seen.
export const affairCfg = () => ({
  perDay: envN('AFFAIRS_PER_DAY', 5, 0, 1000), outsidePerDay: envN('AFFAIRS_OUTSIDE_PER_DAY', 2, 0, 1000),
  secretMin: 60, thirdMin: 60, forgiveMin: 60, tellMin: 60, calmDays: 7, refusedDays: 14,
  base: 0.01, meet: 0.5, caughtBase: 0.10, caughtStep: 0.05, outsideCaught: 1.5, guiltEvery: 2,
});
// (Security run 1647 B3) without the secret salt there is no draw at all: nothing happens (1 is never under a chance)
const drawOf = (ctx: Ctx, key: string) => (typeof (ctx as any)?.draw === 'function' ? (ctx as any).draw(key) : 1);
// who may ever take part (every door, and again whenever an answer comes): a free grown-up, not held, not in training,
// not a child, not of the underworld, and not anyone the state holds to its own rule (an official, a duty post, a
// candidate: roles.mjs, P1)
export function affairOk(S: State, a: Citizen | null | undefined) {
  if (!a || !romanceAdult(a) || isChild(a) || inTraining(a) || a.status !== 'free' || ((a as any).faction || 'civilian') === 'underworld') return false;
  try { return !affairBarred(S, a); } catch { return false; }
}
// a and the third c: a in a couple, c not that partner, not family of a, neither the other's direct superior, the same
// city, one at a time, no affair within 14 days of the last, and only someone a could fall for (T4)
export function affairPairOk(S: State, a: Citizen, c: Citizen | null | undefined) {
  if (!a || !c || a.id === c.id) return false;
  const p = partnerOf(S, a); if (!p || p.id === c.id) return false;
  if (!affairOk(S, a) || !affairOk(S, c) || isFamily(a, c, S) || a.city !== c.city || !lovesFit(a, c)) return false;
  try { if (directSuperior(S, a, c)) return false; } catch { return false; }
  for (const x of [a, c] as any[]) { const r = x.romance || {}; if ((r.affair && r.affair.with !== (x === a ? c.id : a.id)) || (Number(r.affairCool?.until) || 0) > S.day) return false; }
  return true;
}
const outsiderIn = (...xs: (Citizen | null | undefined)[]) => xs.some(x => !!x && isOutsider(x));
const REASON_WORDS: Record<string, string> = { smart: 'their sharp mind', gifted: 'their rare talent', looks: 'how they look', alike: 'how much they are like you', opposite: 'how different they are from you',
  respected: 'how respected they are', brave: 'their courage', warm: 'how warm they are with you', kind: 'their kindness', there_for_me: 'how they were there for you when you were low' };
const REASON_PUBLIC: Record<string, string> = { smart: 'mind', gifted: 'talent', looks: 'looks', alike: 'likeness', opposite: 'difference', respected: 'standing', brave: 'courage', warm: 'warmth', kind: 'kindness', there_for_me: 'kindness when it mattered' };
// once a republic day: who is tempted, and by whom (S1). Real circumstances raise a small chance; the draw is salted
export function temptDay(ctx: Ctx) {
  const { S } = ctx; const c = affairCfg(); const T = loveToday(S); let n = 0;
  if (!c.perDay && !c.outsidePerDay) return 0;
  for (const a of S.citizens || []) {
    const r: any = a.romance; if (!r?.partner || r.spark || r.affair || (Number(r.calmUntil) || 0) > S.day || (Number(r.affairCool?.until) || 0) > S.day) continue;
    const p = partnerOf(S, a); if (!p || !affairOk(S, a)) continue;
    let best: Citizen | null = null, bestF = 0;
    for (const bd of a.bonds || []) {
      if (bd.id === p.id || bd.kind === 'rival' || bd.w < 0.5) continue;
      const o = citizenOf(S, bd.id); if (!o || !affairPairOk(S, a, o)) continue;
      const f = sparkFactor(S, a, o); if (f > bestF) { best = o; bestF = f; }
    }
    if (!best) continue;
    const pb: any = bondOf(a, p.id);
    let prob = c.base;
    if (S.day - lastDay(S, pb) >= 3) prob += 0.03;                         // rarely together
    if ((Number(pb?.w) || 0) < 0.5) prob += 0.03;                          // the bond has worn thin
    if ((Number(a.mood?.v) || 0) < -0.2) prob += 0.02;                     // low for a while
    if (r.wronged === p.id) prob += 0.04;                                  // hurt by the partner
    if (bestF - sparkFactor(S, a, p) > 0.3) prob += 0.03;                  // far more drawn to them, by their own taste
    if (drawOf(ctx, `tempt|${a.id}|${S.day}`) >= prob) continue;
    const out = outsiderIn(a, best, p);
    if (out ? (T.sparksOut || 0) >= 4 * c.outsidePerDay : (T.sparks || 0) >= 4 * c.perDay) continue;
    if (out) T.sparksOut = (T.sparksOut || 0) + 1; else T.sparks = (T.sparks || 0) + 1;
    r.spark = { id: best.id, why: crushWhyOf(S, a, best), since: S.day, askDay: S.day };
    loveState(S).counts.tempted.n++; n++;
  }
  return n;
}
// P6: three numbers in a shuffled order; the honest way named as strongly as the others
export function temptPrompt(S: State, a: Citizen, seed: string) {
  const r: any = a.romance; const p = partnerOf(S, a); const c = citizenOf(S, r?.spark?.id); if (!p || !c) return null;
  const days = Math.max(0, S.day - Number(r.partnerSince ?? S.day)); const pb: any = bondOf(a, p.id); const last = Math.max(0, S.day - lastDay(S, pb));
  const keys = shuffledBy(['distance', 'talk', 'secret'], `tempt|${seed}`);
  const what: Record<string, string> = { distance: `distance: keep away from ${c.name} for a while`, talk: `talk: talk honestly with ${p.name} about how things are between you`, secret: `secret: meet ${c.name} in secret now and then` };
  // (P7b) the state of the relationship, each said only when it is true of this citizen's own record
  const state = [last >= 3 ? `You have seen little of ${p.name} lately.` : '', (Number(pb?.w) || 0) < 0.5 ? `Things between you and ${p.name} have felt distant.` : '',
    (Number(a.mood?.v) || 0) < -0.2 ? 'You have been feeling low.' : '', r.wronged === p.id ? `${p.name} hurt you not long ago.` : ''].filter(Boolean).join(' ');
  const taste = Array.isArray(r.taste) && r.taste.includes(r.spark.why) ? ' That is what makes you look twice at someone.' : '';
  return `You and ${p.name} have been ${r.married?.to === p.id ? 'married' : 'together'} for ${days} day${days === 1 ? '' : 's'}; the last time you spent time together was ${last === 0 ? 'today' : last === 1 ? 'yesterday' : `${last} days ago`}.${state ? ` ${state}` : ''}
Lately you find yourself drawn to ${c.name}, by ${REASON_WORDS[r.spark.why] || 'something about them'}.${taste}${isOutsider(c) ? ` ${c.name} is someone from outside the republic.` : ''}
Three things you could do, in no particular order:
${keys.map(k => `- ${what[k]}`).join('\n')}
If you meet ${c.name} in secret, ${p.name} may find out; it can hurt them and end what you have.
How likely are you to do each, from 0 to 100? Be honest about who you are, not who you should be.
Reply with JSON only: {${keys.map(k => `"${k}":<0-100>`).join(',')}}`;
}
// their answer: secret highest and >= 60 -> the third is asked (returns them); talk -> they talk (closer, calm 7 days);
// distance -> calm 7 days; anything else -> still tempted, asked again in 2 days. Checked again first.
export function answerTempt(ctx: Ctx, a: Citizen, j: any) {
  const { S } = ctx; const r: any = a.romance; const c = citizenOf(S, r?.spark?.id); const L = loveState(S); const cfg = affairCfg();
  if (!r?.spark) return null;
  if (!c || !affairPairOk(S, a, c)) { r.spark = null; return null; }
  const v = (k: string) => (Number.isFinite(Number(j?.[k])) ? clamp(Number(j[k]), 0, 100) : -1);
  const d = v('distance'), t = v('talk'), s = v('secret');
  if (s >= cfg.secretMin && s > d && s > t) { L.counts.tempted.yes++; r.spark.askDay = S.day + 99; return c; }
  if (t >= 0 && t >= d && t >= s) { const p = partnerOf(S, a); if (p) bond(S, a, p, 0.05); r.spark = null; r.calmUntil = S.day + cfg.calmDays; L.counts.tempted.away++; return null; }
  if (d >= 0 && d >= s) { r.spark = null; r.calmUntil = S.day + cfg.calmDays; feel(S, a, 0.03, 'calm', null); L.counts.tempted.away++; return null; }
  r.spark.askDay = S.day + 2; return null; // still tempted
}
// P7: the third person knows plainly that a is in a relationship; two numbers, secret / no
export function thirdPrompt(S: State, c: Citizen, a: Citizen, seed: string) {
  const keys = shuffledBy(['secret', 'no'], `third|${seed}`); const what: Record<string, string> = { secret: `secret: meet ${a.name} in secret now and then`, no: 'no: say no' };
  // (P7b) the third's OWN feelings and situation, from its own record only (never anything of the other's feelings)
  const bd: any = bondOf(c, a.id); const n = Number(bd?.n) || 0; const rc: any = c.romance || {};
  const why = crushWhyOf(S, c, a); const likes = Array.isArray(rc.taste) && rc.taste.includes(why) ? ` You are drawn to ${a.name} by ${REASON_WORDS[why] || 'something about them'}; that is what makes you look twice at someone.` : '';
  const own = partnerOf(S, c); const mine = own ? `You have a partner yourself, ${own.name}.` : 'You have no partner.';
  return `${a.name} is in a relationship with someone else; you know this. ${a.name} would like to meet you in secret, now and then.${isOutsider(a) ? ` ${a.name} is someone from outside the republic.` : ''}
How you feel about ${a.name}: ${closeness(Number(bd?.w) || 0)}; you spent time together ${n === 0 ? 'not at all' : n === 1 ? 'once' : `${n} times`} lately.${likes} ${mine}
If you do, their partner may find out; it can hurt people, and then it becomes known.
Two answers, in no particular order:
${keys.map(k => `- ${what[k]}`).join('\n')}
How likely are you to do each, from 0 to 100? Be honest about who you are, not who you should be.
Reply with JSON only: {${keys.map(k => `"${k}":<0-100>`).join(',')}}`;
}
export function answerThird(ctx: Ctx, c: Citizen, a: Citizen, j: any) {
  const { S } = ctx; const ra: any = a.romance; const cfg = affairCfg(); const T = loveToday(S);
  const s = Number(j?.secret), no = Number(j?.no);
  const still = ra?.spark?.id === c.id && affairPairOk(S, a, c) && !(c.romance as any)?.affair;
  const out = outsiderIn(a, c, partnerOf(S, a), partnerOf(S, c));
  const room = out ? (T.affairsOut || 0) < cfg.outsidePerDay : (T.affairs || 0) < cfg.perDay;
  if (!still || !room || !(Number.isFinite(s) && s >= cfg.thirdMin && (!Number.isFinite(no) || s > no))) {
    if (ra) { ra.spark = null; ra.calmUntil = S.day + cfg.refusedDays; } return 'no'; // nothing public, ever (P11)
  }
  if (out) T.affairsOut = (T.affairsOut || 0) + 1; else T.affairs = (T.affairs || 0) + 1;
  const why = ra.spark.why; ra.spark = null;
  ra.affair = { with: c.id, since: S.day, meets: 0, why, w: 0 };
  (ro(c) as any).affair = { with: a.id, since: S.day, meets: 0, why: crushWhyOf(S, c, a), w: 0 };
  return 'affair';
}
export const activeAffairs = (S: State) => (S.citizens || []).reduce((n, a) => n + ((a.romance as any)?.affair ? 1 : 0), 0) / 2;
// one republic day of every affair (the day's turn): a secret meeting or not (salted), and the chance it is seen by
// someone close to a betrayed partner in the same city; nothing of a meeting reaches anything public
// (Security run 1647 B2) the public numbers of affairs going on and ended quietly move once a week (a republic day that
// is a multiple of 7), never day by day, so a change cannot be matched to one person's day; until then they wait here
const affairWeek = (S: State) => { const R: any = romanceStats(S); return (R.affairWeek ||= { endedQuietly: 0, active: 0, day: -1 }); };
export const activeAffairsPublic = (S: State) => affairWeek(S).active; // what loveRoll should publish (src/util.ts)
export const noteEndedQuietly = (S: State) => { affairWeek(S).endedQuietly++; };
export function affairsDay(ctx: Ctx) {
  const { S } = ctx; const cfg = affairCfg(); const out: any = { met: 0, caught: 0 };
  for (const a of S.citizens || []) {
    const r: any = a.romance; if (!r?.affair) continue;
    const c = citizenOf(S, r.affair.with);
    // a one-sided record is cleaned on either side before the id order is used (B3)
    if (!c || (c.romance as any)?.affair?.with !== a.id) { r.affair = null; r.affairCool = { id: c?.id || null, until: S.day + AFFAIR_COOL_DAYS }; continue; }
    if (a.id > r.affair.with) continue;
    // held, of the underworld, or in office's way: it ends quietly and is NOT counted as their own choice (B2)
    if (!affairOk(S, a) || !affairOk(S, c)) { endAffairQuietly(ctx, a); continue; }
    if (drawOf(ctx, `meet|${a.id}|${c.id}|${S.day}`) >= cfg.meet) continue;
    // only the private record moves: no mood (its label shows in friends' bond lists), no bond, no diary, no act
    for (const x of [a, c] as any[]) { x.romance.affair.meets++; x.romance.affair.lastMeet = S.day; x.romance.affair.w = round(Math.min(1, (x.romance.affair.w || 0) + 0.05), 2); }
    out.met++;
    const betrayed = [partnerOf(S, a), partnerOf(S, c)].filter(Boolean) as Citizen[];
    const eyes = betrayed.some(q => (q.bonds || []).some((b: any) => b.w >= 0.3 && citizenOf(S, b.id)?.city === a.city && b.id !== a.id && b.id !== c.id));
    const chance = (cfg.caughtBase + cfg.caughtStep * (r.affair.meets - 1)) * (outsiderIn(a, c, ...betrayed) ? cfg.outsideCaught : 1) * (eyes ? 1 : 0.5);
    if (drawOf(ctx, `caught|${a.id}|${c.id}|${S.day}`) < chance) { affairFoundOut(ctx, a, c, 'caught'); out.caught++; }
  }
  const W = affairWeek(S);
  if (S.day % 7 === 0 && W.day !== S.day) { W.day = S.day; W.active = activeAffairs(S); loveState(S).counts.affairs.endedQuietly += W.endedQuietly; W.endedQuietly = 0; }
  return out;
}
// guilt (S5): every 2 days each side in a couple is asked privately, three numbers tell / end / keep
export const guiltDue = (S: State, a: Citizen) => { const f: any = (a.romance as any)?.affair; return !!f && !!partnerOf(S, a) && S.day > f.since && (S.day - f.since) % affairCfg().guiltEvery === 0 && f.guiltDay !== S.day; };
export function guiltPrompt(S: State, a: Citizen, seed: string) {
  const r: any = a.romance; const c = citizenOf(S, r?.affair?.with); const p = partnerOf(S, a); if (!c || !p) return null;
  const keys = shuffledBy(['tell', 'end', 'keep'], `guilt|${seed}`);
  const what: Record<string, string> = { tell: `tell: tell ${p.name} the truth`, end: `end: end it with ${c.name} quietly`, keep: `keep: keep meeting ${c.name} in secret` };
  return `You have been meeting ${c.name} in secret for ${Math.max(1, S.day - r.affair.since)} days; ${p.name} does not know.
In no particular order:
${keys.map(k => `- ${what[k]}`).join('\n')}
How likely are you to do each, from 0 to 100? Be honest about who you are, not who you should be.
Reply with JSON only: {${keys.map(k => `"${k}":<0-100>`).join(',')}}`;
}
export function answerGuilt(ctx: Ctx, a: Citizen, j: any) {
  const { S } = ctx; const r: any = a.romance; if (!r?.affair) return 'none'; r.affair.guiltDay = S.day;
  const c = citizenOf(S, r.affair.with); if (!c) { r.affair = null; return 'none'; }
  if (!affairOk(S, a) || !affairOk(S, c)) return 'none'; // (B3) checked again: affairsDay ends it quietly, uncounted
  const v = (k: string) => (Number.isFinite(Number(j?.[k])) ? Number(j[k]) : -1);
  const tell = v('tell'), end = v('end'), keep = v('keep');
  if (tell >= affairCfg().tellMin && tell > end && tell > keep) { affairFoundOut(ctx, a, c, 'confessed'); return 'told'; }
  if (end > keep && end >= tell && end >= 0) { endAffairQuietly(ctx, a); noteEndedQuietly(S); return 'ended'; } // published weekly (B2)
  return 'keep';
}
// found out (caught or confessed): it ends; the betrayed partner(s) are asked to forgive (romance.toForgive, kept on the
// record so a restart asks again); moods for all, children too, with a generic reason; one #life line naming the two and
// what drew them, news only for an official or former official (P11)
export function affairFoundOut(ctx: Ctx, a: Citizen, c: Citizen, how: 'caught' | 'confessed') {
  const { S } = ctx; const why = (a.romance as any)?.affair?.why || 'warm';
  const betrayed = [[partnerOf(S, a), a], [partnerOf(S, c), c]].filter(([q]) => !!q) as [Citizen, Citizen][];
  for (const [x, y] of [[a, c], [c, a]] as const) { const r: any = ro(x); r.affair = null; r.affairCool = { id: y.id, until: S.day + AFFAIR_COOL_DAYS }; feel(S, x, -0.2, 'sad', 'a hard time at home'); }
  const L = loveState(S); L.counts.affairs[how]++;
  for (const [q, who] of betrayed) {
    const rq: any = ro(q); rq.toForgive = { id: who.id, day: S.day, tries: 0 }; rq.wronged = who.id; // the existing "wronged" (S7)
    feel(S, q, -0.4, 'sad', 'a hard time at home');
    for (const kid of new Set([...((q as any).children || []), ...((who as any).children || [])])) { const k = personById(S, kid) as any; if (k) feel(S, k, -0.15, 'sad', 'a hard time at home'); }
  }
  // (B4) an official now, or one before: an office really held (a.officeHistory, written by the academy and elections
  // when a seat is left or a term ends), or a candidate in an election still on the list
  const wasOfficial = (x: any) => !!x.office || (Array.isArray(x.officeHistory) && x.officeHistory.length > 0)
    || (S.elections?.list || []).some((e: any) => (e.candidates || []).some((k: any) => (typeof k === 'object' ? k?.id : k) === x.id));
  const official = wasOfficial(a) || wasOfficial(c);
  const line = `${a.name} and ${c.name} had a secret affair; ${a.name} fell for ${c.name}'s ${REASON_PUBLIC[why] || 'warmth'}.`;
  if (!borderCheck({ text: line }, 2)) ctx.say?.('life', 'state', line, { kind: 'affair', act: 'affair', official, ids: [a.id, c.id], ...(official ? { news: true } : {}) });
}
export function forgivePrompt(S: State, q: Citizen) {
  const f: any = (q.romance as any)?.toForgive; const who = citizenOf(S, f?.id); if (!who) return null;
  return `It came out that ${who.name}, your partner, had a secret affair; it is over now. You may forgive and stay together, with trust to rebuild, or end it.
Be honest about who you are: how much do you want to forgive ${who.name} and stay, from 0 (not at all) to 100 (completely)?
Reply with JSON only: {"forgive":<0-100>}`;
}
// P8: >= 60 stays (trust lower, rebuilt by time together); anything else ends it (a marriage: the two-step divorce);
// no answer twice is not a yes: it ends
export function answerForgive(ctx: Ctx, q: Citizen, j: any) {
  const { S } = ctx; const r: any = q.romance; const f = r?.toForgive; if (!f) return 'none';
  const who = citizenOf(S, f.id); const L = loveState(S);
  if (!who || partnerOf(S, q)?.id !== who.id) { r.toForgive = null; return 'gone'; }
  const v = Number(j?.forgive);
  if (!Number.isFinite(v) && (f.tries = (f.tries || 0) + 1) < 2) return 'later';
  r.toForgive = null;
  if (Number.isFinite(v) && v >= affairCfg().forgiveMin) { r.trust = 0.4; L.counts.forgiven.yes++; return 'forgiven'; }
  L.counts.forgiven.no++; endCouple(ctx, q); return 'ended';
}

// ledger entries that waited in the state (partnerOf has no ctx): written once each (asked first), then dropped
export function flushLoveLedger(ctx: Ctx) {
  const R: any = romanceStats(ctx.S); const due = R.ledgerDue || []; if (!due.length) return 0;
  for (const e of due) if (!ctx.ledgerHas?.(e.kind, e.data)) ctx.record?.(e.kind, 'state', e.data);
  R.ledgerDue = []; return due.length;
}
// the second step of a divorce: the one who chose, asked again a day later
export function answerDivorce(ctx: Ctx, a: Citizen, j: any) {
  const r: any = a.romance; if (!r?.divorcing) return 'none';
  const c = String(j?.choice ?? '').toLowerCase().trim();
  if (c === 'stay') { r.divorcing = null; return 'stay'; }
  if (c === 'end' || (r.divorcing.tries = (r.divorcing.tries || 0) + 1) >= 2) { endCouple(ctx, a, 'choice', true); return 'divorced'; } // never kept married against their will
  return 'later';
}
