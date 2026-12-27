// Small helpers shared by every institution. No dependencies.
import fs from 'node:fs';
import crypto from 'node:crypto';

export function loadDotEnv(file: string) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
}
// Which code is running. A deploy made with `railway up` (an upload, not a GitHub build) has no commit id, so
// the server also fingerprints its own engine: server.mjs, src/ and db/, files sorted by path, line endings
// normalised (a Windows checkout and the upload hash the same). Anyone can compute it from a checkout:
//   node -e "import('./src/util.ts').then(m => console.log(m.codeHash('.')))"
// The citizens /api/state lists in full (at most max). Every seat holder (all ids in S.seats, a list or one id per
// office) and every office holder comes first, so the cap never drops the President or a judge however many
// detainees, candidates or examinees there are (Security #1315: the President fell out once those passed 600 in
// population order). Then founders, the detained, own brains, running candidates, examinees and the 20 richest.
export function pickNotable(S: any, max = 600): any[] {
  const citizens: any[] = Array.isArray(S?.citizens) ? S.citizens : [];
  const seated = new Set(Object.values(S?.seats || {}).flatMap((v: any) => Array.isArray(v) ? v : v ? [v] : []).map(String));
  const running = new Set((S?.elections?.list || []).filter((e: any) => !['done', 'failed'].includes(e.stage)).flatMap((e: any) => (e.candidates || []).map((c: any) => c.id)));
  const examinees = new Set((S?.academy?.rooms || []).map((r: any) => r.agentId));
  const first = new Set<any>(), rest = new Set<any>();
  for (const a of citizens) {
    if (seated.has(a.id) || a.office) first.add(a);
    else if (a.origin === 'founder' || a.status !== 'free' || a.brain || running.has(a.id) || examinees.has(a.id)) rest.add(a);
  }
  for (const a of citizens.slice().sort((x, y) => (y.wallet || 0) - (x.wallet || 0)).slice(0, 20)) if (!first.has(a)) rest.add(a); // the richest
  return [...first, ...rest].slice(0, Math.max(max, first.size));
}

// Runs fn and says how long it took on the wall clock and how much of that the event loop was really busy (blocked):
// time spent awaiting a model or the network is idle time, when the server still answers requests (Pemerintah #1442:
// a judge waiting on Claude made `[step] slow` fire while nothing was blocked). The busy time also counts other work
// done meanwhile (a request served while fn waited), which is small.
// ---------------------------------------------------------------- citizens' Solana wallet addresses (owner, 27 Dec)
// Part of a citizen's identity, shown on their profile. db/citizen-wallets.json holds PUBLIC addresses only:
// { v: 1, owners: [citizen ids], addresses: [base58] }. owners[i] has wallet number i + 1 = addresses[i]; the numbers
// after the owners are spares, handed out in order to citizens not in the list (the 100 born each day, an immigrant, a
// registered agent). The private keys are not in this repository and not on the server; nothing here signs, sends or
// reads the chain.
// Saved: for an owner nothing (a static lookup); for anyone else one whole number a.solanaNo, set once, never changed (a
// large-row field, written once; not a HOT_FIELD). A number is never given twice, also after a restart, a crash between
// the births and the save, or a day rolled over again: the next spare comes after the highest number any citizen holds
// AND the highest `to` of the ledger's wallets_assigned entries (on disk as soon as it is written).
const WALLETS_FILE = new URL('../db/citizen-wallets.json', import.meta.url);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const WALLET_SPARES_WARN = 5000;
export interface WalletBook { owners: Map<string, number>; addresses: string[]; firstSpare: number }
// the book, validated, or null (one log line): a missing or broken file never stops the republic, citizens just show no
// solana field. CITIZEN_WALLETS_FILE may point elsewhere (tests).
export function loadWalletBook(file: string | URL = process.env.CITIZEN_WALLETS_FILE || WALLETS_FILE): WalletBook | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw?.v !== 1 || !Array.isArray(raw.owners) || !Array.isArray(raw.addresses)) throw new Error('not { v: 1, owners: [], addresses: [] }');
    if (raw.addresses.length < raw.owners.length) throw new Error('fewer addresses than owners');
    const owners = new Map<string, number>();
    raw.owners.forEach((id: unknown, i: number) => {
      if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id) || owners.has(id)) throw new Error(`owner ${i + 1} is not a citizen id or is listed twice`);
      owners.set(id, i + 1);
    });
    const seen = new Set<string>();
    raw.addresses.forEach((ad: unknown, i: number) => {
      if (typeof ad !== 'string' || !BASE58.test(ad) || seen.has(ad)) throw new Error(`address ${i + 1} is not base58 of 32-44 characters or is listed twice`);
      seen.add(ad);
    });
    return { owners, addresses: raw.addresses, firstSpare: raw.owners.length + 1 };
  } catch (e) {
    const why = (e as any)?.code === 'ENOENT' ? 'file not found' : String((e as Error)?.message || e).slice(0, 120);
    console.error(`[wallets] citizen wallet file not used (${why}); citizens show no solana field`);
    return null;
  }
}
// a citizen's wallet number, or null: an owner by the list, anyone else by their saved spare (a valid one only)
export function walletNo(book: WalletBook | null, a: any): number | null {
  if (!book || !a?.id) return null;
  const n = book.owners.get(a.id); if (n) return n;
  const s = a.solanaNo;
  return Number.isInteger(s) && s >= book.firstSpare && s <= book.addresses.length ? s : null;
}
// what /api/citizens/:id and the full /api/citizens list show: { no, address }, or null (then no field at all)
export function solanaView(book: WalletBook | null, a: any): { no: number; address: string } | null {
  const no = walletNo(book, a);
  return no ? { no, address: book!.addresses[no - 1] } : null;
}
// The next spares, in the order of `citizens`, to every citizen not in the list who has none (or whose saved one is
// invalid or already held by an earlier citizen). lastTo: the highest number the ledger says was given before.
// Returns { from, to, count, left } (count 0: nothing given); record() is called once for the whole batch.
export function assignWallets(book: WalletBook | null, citizens: any[], { lastTo = 0, day = null as number | null, record = null as null | ((d: any) => void) } = {}) {
  if (!book) return null;
  const used = new Set<number>(); const need: any[] = [];
  let high = Math.max(book.firstSpare - 1, Number.isInteger(lastTo) ? lastTo : 0);
  for (const a of citizens || []) {
    if (!a?.id || book.owners.has(a.id)) continue;
    const s = walletNo(book, a);
    if (s && !used.has(s)) { used.add(s); if (s > high) high = s; continue; }
    need.push(a);
  }
  let next = high + 1, from: number | null = null, to: number | null = null, count = 0;
  for (const a of need) {
    if (next > book.addresses.length) break; // none left: no wallet, no crash
    a.solanaNo = next; from ??= next; to = next; next++; count++;
  }
  const left = Math.max(0, book.addresses.length - Math.max(high, to ?? 0));
  if (count && record) record({ from, to, count, day });
  if (left < WALLET_SPARES_WARN) console.error(`[wallets] ${left} spare wallet addresses left${need.length > count ? ` (${need.length - count} citizens got none)` : ''}`);
  return { from, to, count, left };
}

export async function measureBusy<T>(fn: () => T | Promise<T>): Promise<{ value: T; wallMs: number; busyMs: number }> {
  const t0 = performance.now(), e0 = performance.eventLoopUtilization();
  const value = await fn();
  const d = performance.eventLoopUtilization(e0);
  return { value, wallMs: Math.round(performance.now() - t0), busyMs: Math.round(d.active) };
}

export function codeHash(root: string): string {
  const files: string[] = [];
  const walk = (rel: string) => {
    const abs = `${root}/${rel}`;
    let st; try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs)) walk(`${rel}/${n}`); return; }
    if (/\.(m?js|ts|sql)$/.test(rel)) files.push(rel);
  };
  for (const top of ['server.mjs', 'src', 'db']) walk(top);
  const h = crypto.createHash('sha256');
  for (const rel of files.sort()) h.update(rel + '\0' + fs.readFileSync(`${root}/${rel}`, 'utf8').replace(/\r\n/g, '\n') + '\0');
  return h.digest('hex').slice(0, 16);
}
// The commit id, when the platform or the deploy gives one: Railway sets RAILWAY_GIT_COMMIT_SHA on GitHub builds;
// BUILD_COMMIT can be set by hand. Only a hex id is shown; anything else counts as missing.
export function buildInfo(root: string, env = process.env) {
  const hex = v => (/^[0-9a-f]{7,40}$/i.test(String(v || '')) ? String(v).toLowerCase() : null);
  const id = v => (/^[A-Za-z0-9-]{1,64}$/.test(String(v || '')) ? String(v) : null);
  return {
    commit: hex(env.RAILWAY_GIT_COMMIT_SHA) || hex(env.BUILD_COMMIT),
    deployment: id(env.RAILWAY_DEPLOYMENT_ID),
    code: codeHash(root),
    startedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- the republic's clock zone (REPUBLIC_TZ)
// The republic keeps the wall clock of a real time zone (default America/New_York, Eastern Time, daylight saving
// handled by the zone rules): a republic day starts at local midnight, and every "hour of the day" in the engine
// ((now - foundedAt) mod day) is local time. foundedAt is the clock's anchor: alignClock moves it so local midnight
// is a day boundary, keeping the day number the republic is on (a day never goes back and never skips).
export const DEFAULT_TZ = 'America/New_York';
const tzFormatters = new Map<string, Intl.DateTimeFormat>();
function tzFmt(tz: string) {
  let f = tzFormatters.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); tzFormatters.set(tz, f); }
  return f;
}
export function validTz(tz: unknown): string {
  const s = String(tz || '').trim();
  if (!s || s.length > 64 || !/^[A-Za-z_+\-/0-9]+$/.test(s)) return DEFAULT_TZ;
  try { tzFmt(s).format(0); return s; } catch { return DEFAULT_TZ; }
}
// local wall-clock parts of instant t in zone tz
export function tzParts(t: number, tz: string) {
  const p = Object.fromEntries(tzFmt(tz).formatToParts(new Date(t)).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, h: p.hour % 24, min: p.minute, s: p.second };
}
// how far local time is ahead of UTC at instant t (ms; New York is -5 h in winter, -4 h in summer)
export function tzOffsetMs(t: number, tz: string) {
  const p = tzParts(t, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(t / 1000) * 1000;
}
// the instant of local midnight that starts the local day containing t
export function tzMidnight(t: number, tz: string) {
  const p = tzParts(t, tz); const wall = Date.UTC(p.y, p.m - 1, p.d);
  const guess = wall - tzOffsetMs(t, tz);
  return wall - tzOffsetMs(guess, tz); // the offset at midnight itself (a zone changes its offset at 02:00, not at 00:00)
}
// short label for the zone: 'ET' for New York, else the zone's own abbreviation now (e.g. CET, PST)
export function tzInfo(t: number, tz: string) {
  let abbr = '';
  try { abbr = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(t)).find(x => x.type === 'timeZoneName')?.value || ''; } catch { /* plain zone */ }
  const off = tzOffsetMs(t, tz) / 60000; const sign = off < 0 ? '-' : '+'; const a = Math.abs(off);
  return { tz, label: tz === 'America/New_York' ? 'ET' : abbr || tz, abbr, utcOffset: `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}` };
}
// Where the clock's anchor must be at instant now for the republic's current day `day`: now minus the local wall
// time since 00:00, minus (day - 1) days. So (now - anchor) mod day reads the wall clock, also on the two days a
// year with 23 or 25 hours (the anchor moves by an hour at the change, and the next day still starts at local
// midnight). Only for real days (dayMs = 24 h). Returns the new anchor, the census hour shift that keeps hour
// numbers from going back, and the change in minutes (0 when already aligned).
export function alignClock(c: { foundedAt: number; day: number; hourShift?: number }, now: number, tz: string, dayMs = 86400000) {
  if (dayMs !== 86400000) return { foundedAt: c.foundedAt, hourShift: c.hourShift || 0, deltaMin: 0 };
  const p = tzParts(now, tz);
  const wall = ((p.h * 60 + p.min) * 60 + p.s) * 1000 + (((now % 1000) + 1000) % 1000);
  const target = now - wall - (c.day - 1) * dayMs;
  const delta = target - c.foundedAt;
  if (Math.abs(delta) < 1000) return { foundedAt: c.foundedAt, hourShift: c.hourShift || 0, deltaMin: 0 };
  // census hours count (now - foundedAt) / hour: moving the anchor later would make them go back; the shift
  // (rounded up) keeps them going forward
  return { foundedAt: target, hourShift: (c.hourShift || 0) + Math.ceil(delta / 3600000), deltaMin: Math.round(delta / 60000) };
}

// ---------------------------------------------------------------- where everyone is (GET /api/whereabouts)
// The People box's whereabouts(S, city) gives { at, hour, night, people: [[id, where, act], ...] } for one city. This
// cleans it for the public: ids must look like citizen ids, `where` must be a known place (anything else reads as
// 'unknown'), `act` goes through the caller's text cleaner (length cap, border check), and the answer stays under
// maxBytes: first the acts go, then the tail of the list (counted in `more`). With opts.keyOf each row gets a fourth
// element, the key of the building the person is in (see server.mjs, "one place for everyone"): null when not in one.
export function cleanWhereabouts(raw: any, opts: { city: string; places: Set<string>; text: (v: unknown, max: number) => string; maxBytes?: number; keyOf?: (id: string, where: string) => string | number | null }) {
  const people: any[][] = [];
  for (const p of Array.isArray(raw?.people) ? raw.people : []) {
    if (!Array.isArray(p) || typeof p[0] !== 'string' || !/^[a-z0-9-]{1,40}$/.test(p[0])) continue;
    const where = typeof p[1] === 'string' && opts.places.has(p[1]) ? p[1] : 'unknown';
    const act = p[2] == null ? null : opts.text(p[2], 40) || null;
    people.push(opts.keyOf ? [p[0], where, act, opts.keyOf(p[0], where) ?? null] : [p[0], where, act]);
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out: any = { city: opts.city, at: num(raw?.at) ?? Date.now(), hour: num(raw?.hour), night: raw?.night === true, people, more: 0 };
  return capWhereabouts(out, opts.maxBytes ?? 150000);
}
// a copy of a cleaned answer under maxBytes: first the acts go, then the tail of the list (counted in `more`); the
// answer passed in is left whole (the server keeps the whole list to count each building)
export function capWhereabouts(view: any, maxBytes = 150000) {
  if (!Number.isFinite(maxBytes) || JSON.stringify(view).length <= maxBytes) return view;
  const out = { ...view, people: view.people.map((p: any[]) => { const q = p.slice(); q[2] = null; return q; }) };
  while (out.people.length && JSON.stringify(out).length > maxBytes) { const cut = Math.max(1, Math.ceil(out.people.length * 0.05)); out.people.length -= cut; out.more += cut; }
  return out;
}

// ---------------------------------------------------------------- a fair grade (owner, 16 Nov)
// A city's result is its own change MINUS the average change of the other cities over the same days (so a park is not
// graded E because every city's mood fell when the basic income was cut); a nation's is its change minus the trend it
// was already on. Without a comparison the raw change is used and the text says so. The grade compares that own effect
// with max(|before|, floor), floor being the size of a change that matters for this number (mood 0.1, a share 0.02).
//   fairGrade({ name, before, after, others?: number[] (other cities' changes), trend?: number (expected change),
//               better: 'up'|'down', floor, fmt? }) -> { grade A-E, own, compare, effect, raw, measured: true, text }
// Without a number before (or now) nothing can be measured: grade null, measured false and an honest text, never an
// E for a number nobody recorded (owner, 17 Nov: NaN baselines graded E taught officials the wrong lesson).
export function fairGrade(o: { name: string; before: number; after: number; others?: number[] | null; trend?: number | null; better: 'up' | 'down'; floor: number; fmt?: (v: number) => string }) {
  if (!Number.isFinite(o.before) || !Number.isFinite(o.after))
    return { grade: null, own: null, compare: null, effect: null, raw: true, measured: false, text: `${o.name}: not measured (${Number.isFinite(o.before) ? 'no number now' : 'no number from before it started'}), no grade` };
  const fmt = o.fmt || ((v: number) => String(Math.round(v * 1000) / 1000));
  const sgn = (v: number) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${fmt(Math.abs(v))}`;
  const own = o.after - o.before;
  const others = (o.others || []).filter(v => Number.isFinite(v));
  const compare = others.length ? others.reduce((x, y) => x + y, 0) / others.length : Number.isFinite(o.trend as number) ? (o.trend as number) : null;
  const effect = own - (compare ?? 0);
  // (rounded first: a float edge must not decide a grade; within +-2% of the scale is "about no effect")
  const rel = Math.round(((o.better === 'up' ? effect : -effect) / Math.max(Math.abs(o.before), o.floor > 0 ? o.floor : 0.01)) * 10000) / 10000;
  const grade = rel > 0.05 ? 'A' : rel > 0.02 ? 'B' : rel >= -0.02 ? 'C' : rel >= -0.05 ? 'D' : 'E';
  const vs = others.length ? `, other cities avg ${sgn(compare!)}` : compare != null ? `, trend before ${sgn(compare)}` : ', no comparison (raw change)';
  const text = `${o.name} ${fmt(o.before)} -> ${fmt(o.after)} (${sgn(own)})${vs}: own effect ~${sgn(effect)} -> ${grade}`;
  return { grade, own, compare, effect, raw: compare == null, measured: true, text };
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const pick = a => a[Math.floor(Math.random() * a.length)];
export const chance = p => Math.random() < p;
export const rint = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
export const round = (v, d = 0) => { const f = 10 ** d; return Math.round(v * f) / f; };
export function weighted(ws) {
  let r = Math.random() * ws.reduce((x, y) => x + y, 0);
  for (let i = 0; i < ws.length; i++) if ((r -= ws[i]) < 0) return i;
  return ws.length - 1;
}
export function shuffle<T>(a: T[]): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}
export const uid = p => p + '_' + crypto.randomBytes(5).toString('hex');
export const slug = s => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
export const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const cai = n => Math.round(n).toLocaleString('en-US') + ' CAI';

// Citizen lookup by id in O(1). The index is rebuilt when the population array changes size or identity
// (citizens are only ever appended, or the array is replaced when one is removed), so it never goes stale.
const citizenIndex = new WeakMap<object, Map<string, any>>();
export function citizenById(S: any, id: string | null | undefined) {
  if (id == null) return undefined;
  let m = citizenIndex.get(S.citizens);
  if (!m || m.size !== S.citizens.length) { m = new Map(S.citizens.map(a => [a.id, a])); citizenIndex.set(S.citizens, m); }
  return m.get(String(id));
}
