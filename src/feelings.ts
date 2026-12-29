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
import { cleanText, clamp, round, isChild, isFamily } from './util.ts';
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
  }).filter(Boolean);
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
export function lessonStats(S: State) { const d: any = ((S as any).daily ||= {}); return (d.lessons ||= { written: {}, applied: {} }); }
export function learn(S: State, a: Citizen, kind: string, lesson: string | null, hint: { act: string; topic?: string; office?: string; days?: number }) {
  if (!a) return;
  if (lesson) {
    const line = cleanText(`Day ${S.day}: ${lesson}`, 200);
    a.lifeLessons = [...(a.lifeLessons || []).filter((x: string) => x !== line), line].slice(-3);
    a.diary = [...(a.diary || []), { day: S.day, act: 'lesson', line: cleanText(lesson, 90), note: '' }].slice(-6);
  }
  a.lessonHint = { kind, act: hint.act, topic: hint.topic || null, office: hint.office || null, day: S.day, until: S.day + (hint.days || 3) };
  const L = lessonStats(S); L.written[kind] = (L.written[kind] || 0) + 1;
}
export function activeHint(S: State, a: Citizen) { const h = a?.lessonHint; return h && S.day <= h.until ? h : null; }
// what they did now: an act the lesson pointed to (job_hunt is what 'work' becomes for someone looking for work), or,
// after being caught, a temptation resisted
export function noteLessonApplied(S: State, a: Citizen, what: string, resisted: boolean) {
  const h = activeHint(S, a); if (!h) return false;
  const hit = h.act === 'resist' ? resisted : h.act === what || (h.act === 'work' && what === 'job_hunt');
  if (!hit) return false;
  const L = lessonStats(S); L.applied[h.kind] = (L.applied[h.kind] || 0) + 1; a.lessonHint = null;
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
export const ROMANCE_PUBLIC = { newCouple: true, refusals: true, breakups: true, crushOnOwnProfile: true, ownedAgents: 'couples-only' };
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
  if (!o || !brainMayLove(a) || !brainMayLove(o) || isFamily(a, o)) {
    for (const x of [a!, o].filter(Boolean) as Citizen[]) { const r = x.romance; if (r && (r.partner === id || r.partner === a!.id)) { r.partner = null; r.partnerSince = null; r.wronged = null; } }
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
  r.crush = null; r.crushSince = null; if (faded) romanceStats(S).crushes.faded++;
}
// a private lesson: in their own life lessons (their own next prompt) and as a hint, never in the public diary
function privateLesson(S: State, a: Citizen, kind: string, text: string, act: string) {
  a.lifeLessons = [...(a.lifeLessons || []), cleanText(`Day ${S.day}: ${text}`, 200)].slice(-3);
  a.lessonHint = { kind, act, topic: null, office: null, day: S.day, until: S.day + 2 };
  const L = lessonStats(S); L.written[kind] = (L.written[kind] || 0) + 1;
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
const meetable = (S: State, a: Citizen, b: Citizen | null) => !!b && b !== a && b.status === 'free' && b.city === a.city && (!b.brain || isOutsider(b)) && !isChild(b) && !isChild(a);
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
  bond(S, a, b, MEET.W);
  feel(S, a, 0.06, 'happy', `time with ${b.name}`); feel(S, b, 0.05, 'happy', `time with ${a.name}`);
  together(S, a, b);
  return true;
}
function maybeCrush(S: State, a: Citizen, b: Citizen) {
  if (!canConfess(a) || !romanceAdult(b) || isFamily(a, b) || partnerOf(S, a) || partnerOf(S, b)) return false;
  const r = a.romance;
  if (r?.crush || (r?.cooldownUntil ?? -1) > S.day || (r?.refusedBy?.[b.id] || 0) >= ROMANCE.NO_MAX || (r?.exes?.[b.id] ?? -1) > S.day) return false;
  if ((b.romance?.exes?.[a.id] ?? -1) > S.day) return false;
  const bd = bondOf(a, b.id); if (!bd || bd.w < ROMANCE.CRUSH_W || (Number(bd.n) || 0) < ROMANCE.TOGETHER_N || STICKY.has(bd.kind)) return false;
  // (Security run 1596) a crush with an agent from outside on either side has its own day's room, so outsiders never use
  // up the citizens' ROMANCE_CRUSHES_PER_DAY
  const R = romanceStats(S); const out = withOutside(a, b);
  if (out ? (R.today.outsideCrushes || 0) >= ROMANCE.OUTSIDE_CRUSHES_PER_DAY : R.today.crushes >= ROMANCE.CRUSHES_PER_DAY) return false;
  if (fnv(`crush|${a.id}|${b.id}|${S.day}`) % 100 >= ROMANCE.CRUSH_CHANCE) return false;
  const me = ro(a); me.crush = b.id; me.crushSince = S.day;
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
  if (!b || !bd || bd.kind !== 'crush' || S.day - lastDay(S, bd) > ROMANCE.WINDOW_DAYS || (r.refusedBy?.[b.id] || 0) >= ROMANCE.NO_MAX || isFamily(a, b)) { clearCrush(S, a, true); return null; }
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
  const still = romanceAdult(a) && romanceAdult(b) && !isFamily(a, b) && !partnerOf(S, a) && !partnerOf(S, b) && citizenOf(S, b.id) === b;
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
export function endCouple(ctx: Ctx, a: Citizen, why: 'choice' | 'repair' = 'choice') {
  const { S } = ctx; const p = partnerOf(S, a); if (!p) return false;
  const R = romanceStats(S);
  for (const [x, y] of [[a, p], [p, a]] as const) {
    const r = ro(x); r.partner = null; r.partnerSince = null; r.wronged = null; r.exes ||= {}; r.exes[y.id] = S.day + ROMANCE.EX_DAYS;
    r.cooldownUntil = Math.max(r.cooldownUntil ?? -1, S.day + ROMANCE.AFTER_BREAKUP_DAYS);
    const bd = bondOf(x, y.id); if (bd) { bd.w = round(bd.w * 0.5, 3); upsert(S, x, y.id, 0, null, true); }
  }
  feel(S, a, -0.15, 'sad', 'a hard day'); feel(S, p, -0.3, 'sad', 'a hard day'); // private reasons: shown in friends' prompts
  R.breakups++; R.couples.ended++; R.couples.now = Math.max(0, R.couples.now - 1);
  sayRomance(ctx, 'breakup', a, p);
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
