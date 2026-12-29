// Small helpers shared by every institution. No dependencies.
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';

// ---------------------------------------------------------------- a client's address, as a key for per-address limits
// mode 'page' (reading, poke, say...): an IPv4 address as it is, an IPv6 address by its /64, so neighbours on one
// provider do not block each other. mode 'register' (the registration limits: 5 living agents, the cooldown, bans;
// security run 1498): an IPv6 address by its /48 (one person's free tunnel or home allocation), and the free tunnels as
// ONE address each (Teredo 2001::/32, Hurricane Electric's tunnel broker 2001:470::/32). In both modes an IPv4 address
// carried inside IPv6 counts as that IPv4 address: IPv4-mapped ::ffff:0:0/96, NAT64 64:ff9b::/96, 6to4 2002::/16.
// Anything that is not a valid IP (net.isIP) is '' (the caller ignores it).
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const dotted = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/); // an IPv4 tail (::ffff:1.2.3.4)
  if (dotted) {
    if (net.isIP(dotted[2]) !== 4) return null;
    const o = dotted[2].split('.').map(Number);
    s = `${dotted[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const parts = s.split('::'); if (parts.length > 2) return null;
  const l = parts[0] ? parts[0].split(':') : [], r = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = parts.length === 2 ? 8 - l.length - r.length : 0; if (fill < 0) return null;
  const g = [...l, ...Array(fill).fill('0'), ...r].map(x => /^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN);
  return g.length === 8 && g.every(n => Number.isInteger(n)) ? g : null;
}
const v4of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
const hexOf = (g: number[]) => g.map(n => n.toString(16)).join(':');
// The client's address key for a request. Behind the proxy (Railway, TRUST_PROXY=1) only X-Real-IP counts (the edge
// sets it to the true client); without a valid one the request is 'unknown', ONE shared bucket, never an
// x-forwarded-for entry (the rightmost is an internal hop that changes per connection, security run 1506). Not behind
// a proxy (local runs, the tests): X-Real-IP, else the rightmost valid x-forwarded-for entry, else the socket.
export function requestAddress(headers: Record<string, any>, remote: unknown, behindProxy: boolean, mode: 'page' | 'register' = 'page'): string {
  const key = (raw: unknown) => addressKey(raw, mode);
  if (behindProxy) return key(headers['x-real-ip']) || 'unknown';
  if (headers['x-forwarded-for'] != null || headers['x-real-ip'] != null) {
    const real = key(headers['x-real-ip']); if (real) return real;
    const xff = String(headers['x-forwarded-for'] || '').split(',').map(key).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return key(remote) || 'unknown';
}
export function addressKey(raw: unknown, mode: 'page' | 'register' = 'page'): string {
  const ip = String(raw ?? '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v = net.isIP(ip);
  if (v === 4) return ip;
  if (v !== 6) return '';
  const g = v6Groups(ip); if (!g) return '';
  if (g.slice(0, 5).every(n => n === 0) && g[5] === 0xffff) return v4of(g[6], g[7]);              // ::ffff:0:0/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(n => n === 0)) return v4of(g[6], g[7]); // 64:ff9b::/96
  if (g[0] === 0x2002) return v4of(g[1], g[2]);                                                      // 2002::/16
  if (mode === 'register') {
    if (g[0] === 0x2001 && g[1] === 0) return '2001::/32';          // Teredo: anyone, one address
    if (g[0] === 0x2001 && g[1] === 0x470) return '2001:470::/32';  // Hurricane Electric's free tunnels: one address
    return `${hexOf(g.slice(0, 3))}::/48`;
  }
  return `${hexOf(g.slice(0, 4))}::/64`;
}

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
// ---------------------------------------------------------------- citizens' Solana wallets (owner, 27 Dec)
// Every citizen, an outside agent too, has a Solana wallet address on their profile:
//   - by default a 'project' wallet: an address of the project's book (db/citizen-wallets.json, PUBLIC addresses only:
//     { v: 1, owners: [citizen ids], addresses: [base58] }). owners[i] has number i + 1; anyone else gets the next spare
//     (a.solanaNo), set once and never given twice (after a restart, a crash, a day rolled over again: the next spare
//     is after the highest number any citizen holds and the highest `to` on the ledger's wallets_assigned entries).
//     A 'project' wallet is run by the project; the project never hands out its private key.
//   - or the agent's owner gives THEIR OWN public address (a.solanaOwn): then that one is shown; the spare number, once
//     given, stays reserved for that citizen (so going back to the project's wallet keeps the same one).
// The private keys of the book are not in this repository and not on the server; nothing here signs, sends or reads the
// chain. An address given by an owner must be base58 of exactly 32 bytes AND a valid ed25519 point (a public key: a
// private seed fails about half the time, a 64-byte secret key never decodes to 32 bytes), and not one of the book's.
const WALLETS_FILE = new URL('../db/citizen-wallets.json', import.meta.url);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const WALLET_SPARES_WARN = 5000;
// the only text shown for an address that is not accepted: never the input itself (it may be a private key)
export const SOLANA_ADDRESS_ERROR = 'not a valid Solana public address: send the public address (base58, 32 bytes), never a private key or seed phrase';
export interface WalletBook { owners: Map<string, number>; addresses: string[]; firstSpare: number; addressSet: Set<string> }
// the book, validated, or null (one log line): a missing or broken file never stops the republic, citizens just show no
// project wallet. CITIZEN_WALLETS_FILE may point elsewhere (tests).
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
    const addressSet = new Set<string>();
    raw.addresses.forEach((ad: unknown, i: number) => {
      if (typeof ad !== 'string' || !BASE58.test(ad) || addressSet.has(ad)) throw new Error(`address ${i + 1} is not base58 of 32-44 characters or is listed twice`);
      addressSet.add(ad);
    });
    return { owners, addresses: raw.addresses, firstSpare: raw.owners.length + 1, addressSet };
  } catch (e) {
    const why = (e as any)?.code === 'ENOENT' ? 'file not found' : String((e as Error)?.message || e).slice(0, 120);
    console.error(`[wallets] citizen wallet file not used (${why}); citizens show no project wallet`);
    return null;
  }
}
// base58 -> bytes (leading '1's are leading zero bytes); null when a character is not base58
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_INDEX = Object.fromEntries([...B58_ALPHABET].map((c, i) => [c, BigInt(i)]));
export function base58Decode(s: string): Uint8Array | null {
  let n = 0n;
  for (const c of s) { const v = B58_INDEX[c]; if (v === undefined) return null; n = n * 58n + v; }
  const out: number[] = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
// a valid ed25519 point: y < p and x^2 = (y^2 - 1) / (d*y^2 + 1) has a square root (Jacobi symbol of the product,
// d*y^2 + 1 is never 0), no modular power
const ED_P = 2n ** 255n - 19n;
const edInv = (a: bigint) => { let r0 = ((a % ED_P) + ED_P) % ED_P, r1 = ED_P, s0 = 1n, s1 = 0n; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return ((s0 % ED_P) + ED_P) % ED_P; };
const ED_D = ((-121665n * edInv(121666n)) % ED_P + ED_P) % ED_P;
function jacobi(a: bigint, n: bigint): bigint {
  a %= n; if (a < 0n) a += n; let t = 1n;
  while (a !== 0n) { while ((a & 1n) === 0n) { a >>= 1n; const r = n & 7n; if (r === 3n || r === 5n) t = -t; } [a, n] = [n, a]; if ((a & 3n) === 3n && (n & 3n) === 3n) t = -t; a %= n; }
  return n === 1n ? t : 0n;
}
export function isEd25519Point(bytes: Uint8Array | null): boolean {
  if (!bytes || bytes.length !== 32) return false;
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= ED_P) return false;
  const y2 = (y * y) % ED_P, u = (y2 - 1n + ED_P) % ED_P, v = (ED_D * y2 + 1n) % ED_P;
  return jacobi((u * v) % ED_P, ED_P) !== -1n;
}
// an address an agent's owner may give as their own: a string of base58 that decodes to exactly 32 bytes, a valid
// ed25519 point, and not an address of the project's book. Returns the address or null (then SOLANA_ADDRESS_ERROR)
export function validSolanaAddress(address: unknown, book: WalletBook | null): string | null {
  if (typeof address !== 'string' || !BASE58.test(address)) return null;
  if (book?.addressSet.has(address)) return null;
  return isEd25519Point(base58Decode(address)) ? address : null;
}
// a citizen's project wallet number, or null: an owner by the list, anyone else by their saved spare (a valid one only)
export function walletNo(book: WalletBook | null, a: any): number | null {
  if (!book || !a?.id) return null;
  const n = book.owners.get(a.id); if (n) return n;
  const s = a.solanaNo;
  return Number.isInteger(s) && s >= book.firstSpare && s <= book.addresses.length ? s : null;
}
// what a profile shows: the owner's own address, else the project's wallet, else null (no field at all)
export function solanaView(book: WalletBook | null, a: any): { address: string; by: 'owner' } | { no: number; address: string; by: 'project' } | null {
  if (typeof a?.solanaOwn === 'string' && BASE58.test(a.solanaOwn)) return { address: a.solanaOwn, by: 'owner' };
  const no = walletNo(book, a);
  return no ? { no, address: book!.addresses[no - 1], by: 'project' } : null;
}
// The next spares, in the order of `citizens`, to every citizen not in the list who has none (or whose saved one is
// invalid or already held by an earlier citizen). lastTo: the highest number the ledger says was given before.
// Returns { from, to, count, left, high } (count 0: nothing given); record() is called once for the whole batch.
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
    if (next > book.addresses.length) break; // none left: no project wallet, no crash
    a.solanaNo = next; from ??= next; to = next; next++; count++;
  }
  const top = Math.max(high, to ?? 0), left = Math.max(0, book.addresses.length - top);
  if (count && record) record({ from, to, count, day });
  if (left < WALLET_SPARES_WARN) console.error(`[wallets] ${left} spare wallet addresses left${need.length > count ? ` (${need.length - count} citizens got none)` : ''}`);
  return { from, to, count, left, high: top };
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
// Never a child (bayi-ai F2): children live in S.children, and one found in S.citizens by mistake is not returned either.
export function citizenById(S: any, id: string | null | undefined) {
  if (id == null) return undefined;
  let m = citizenIndex.get(S.citizens);
  if (!m || m.size !== S.citizens.length) { m = new Map(S.citizens.map(a => [a.id, a])); citizenIndex.set(S.citizens, m); }
  const a = m.get(String(id));
  return a && isChild(a) ? undefined : a;
}

// ---------------------------------------------------------------- children of two AI citizens (bayi-ai F1-F12)
// A child (primary, middle or high school) lives in S.children, never in S.citizens, so no module that picks citizens
// (romance, crime, courts, votes, work) can pick one. isChild is the second fence at those entry points (F9).
export const CHILD_STAGES = ['sd', 'smp', 'sma'] as const;
export const isChild = (a: any) => !!a?.childhood && (CHILD_STAGES as readonly string[]).includes(a.childhood.stage);
// A child's id: 'child-' and 20 hex digits (26 characters). Registration ids come from slug() (at most 24 characters)
// and the daily births are first-last names, so neither can ever produce one (F3); safe in a URL ([a-z0-9-]{1,40}).
export const CHILD_ID_RE = /^child-[0-9a-f]{20}$/;
export const isChildId = (id: unknown) => typeof id === 'string' && CHILD_ID_RE.test(id);
// deterministic from the parents (order-free) and the couple's child number, so a birth replayed after a crash gets
// the same id and is found (never made twice)
export function childIdFor(parentA: string, parentB: string, n: number): string {
  const [x, y] = [String(parentA), String(parentB)].sort();
  return 'child-' + crypto.createHash('sha256').update(`child|${x}|${y}|${Math.floor(Number(n) || 0)}`).digest('hex').slice(0, 20);
}
const childIndex = new WeakMap<object, Map<string, any>>();
export function childById(S: any, id: string | null | undefined) {
  const list = S?.children;
  if (id == null || !Array.isArray(list)) return undefined;
  let m = childIndex.get(list);
  if (!m || m.size !== list.length) { m = new Map(list.map(a => [a.id, a])); childIndex.set(list, m); }
  return m.get(String(id));
}
// anyone by id, a child or a citizen: for the school, profiles, the map and families only (F2)
export const personById = (S: any, id: string | null | undefined) => childById(S, id) || citizenById(S, id);
// The one id check (F3): taken when a citizen or a child has it, it departed, the wallet book lists it as an owner, or
// it is in the children's namespace (reserved even before such a child exists). Registration and births use it.
export function idTaken(S: any, id: unknown, book: { owners?: Map<string, number> } | null = null): boolean {
  if (typeof id !== 'string' || !id) return true;
  if (isChildId(id)) return true;
  let m = citizenIndex.get(S.citizens);
  if (!m || m.size !== S.citizens.length) { m = new Map(S.citizens.map(a => [a.id, a])); citizenIndex.set(S.citizens, m); }
  if (m.has(id) || childById(S, id)) return true;
  if ((S.departedIds || []).includes(id)) return true;
  return !!book?.owners?.has(id);
}
// The money in the republic (the census): treasury + every wallet, the children's included (K4: a birth moves the
// parents' grant to the child, so the total never changes); debt likewise
export function moneyOf(S: any): { supply: number; wallets: number; debt: number } {
  let wallets = 0, debt = 0;
  for (const list of [S?.citizens || [], S?.children || []]) for (const a of list) { wallets += Number(a?.wallet) || 0; debt += Number(a?.debt) || 0; }
  return { supply: (Number(S?.treasury) || 0) + wallets, wallets, debt };
}
// Family (F6, nikah-selingkuh P2, Security 3): never a couple, a proposal or an affair, also as adults, FOR EVER.
//  - by blood or adoption: parent and child (either side's parents/children), brothers and sisters (one parent or two
//    in common: the adoptive parents are written into parents/children like any others);
//  - by marriage: the spouse's parents and children (step and in-law), read from romance.married;
//  - for ever: a.familyEver / b.familyEver (noteFamily writes both sides and nothing clears it), so it still holds after
//    a divorce, a student leaving their adoptive family, or anyone leaving the republic. The spouse is not "family".
// With S (optional, src/roles.mjs passes it), a spouse's brothers and sisters count too, also those who arrive after the
// wedding (a newborn sibling, a sibling adopted later; Security #1843); a spouse's later children are already covered
// by their parents field.
export function isFamily(a: any, b: any, S: any = null): boolean {
  if (!a || !b || !a.id || !b.id || a.id === b.id) return false;
  if (S && spouseSibling(S, a, b)) return true;
  const pa: string[] = Array.isArray(a.parents) ? a.parents : [], pb: string[] = Array.isArray(b.parents) ? b.parents : [];
  if (pa.includes(b.id) || pb.includes(a.id)) return true;
  const ca: string[] = Array.isArray(a.children) ? a.children : [], cb: string[] = Array.isArray(b.children) ? b.children : [];
  if (ca.includes(b.id) || cb.includes(a.id)) return true;
  if (pa.some(p => pb.includes(p))) return true;
  if ((Array.isArray(a.familyEver) && a.familyEver.includes(b.id)) || (Array.isArray(b.familyEver) && b.familyEver.includes(a.id))) return true;
  // step and in-law through a marriage now in force
  const sa = a.romance?.married?.to, sb = b.romance?.married?.to;
  if (sa && sa !== b.id && (pb.includes(sa) || cb.includes(sa))) return true;
  if (sb && sb !== a.id && (pa.includes(sb) || ca.includes(sb))) return true;
  return false;
}
// b is a brother or sister of a's spouse now (or the other way round): they share a parent
function spouseSibling(S: any, a: any, b: any): boolean {
  for (const [x, y] of [[a, b], [b, a]]) {
    const sid = x.romance?.married?.to; if (!sid || sid === y.id) continue;
    const sp = personById(S, sid); if (!sp) continue;
    const ps: string[] = Array.isArray(sp.parents) ? sp.parents : [], py: string[] = Array.isArray(y.parents) ? y.parents : [];
    if (ps.some(p => py.includes(p))) return true;
  }
  return false;
}
// Write a family tie that lasts for ever (both sides; idempotent; at most FAMILY_EVER_MAX ids each, which a family never
// reaches). Call it at a birth, an adoption becoming official, and a wedding (with each of the spouse's parents,
// children and siblings): noteFamilyOfMarriage does the wedding's part.
export const FAMILY_EVER_MAX = 500;
export function noteFamily(S: any, a: any, b: any): boolean {
  if (!a?.id || !b?.id || a.id === b.id) return false;
  let changed = false;
  for (const [x, y] of [[a, b], [b, a]]) {
    const list: string[] = Array.isArray(x.familyEver) ? x.familyEver : (x.familyEver = []);
    if (!list.includes(y.id) && list.length < FAMILY_EVER_MAX) { list.push(y.id); changed = true; }
  }
  void S; return changed;
}
// at a wedding: each spouse becomes family for ever of the other's parents, children and brothers and sisters
// (personById: children in S.children too)
export function noteFamilyOfMarriage(S: any, a: any, b: any): number {
  let n = 0;
  const kin = (x: any) => {
    const ids = new Set<string>([...(Array.isArray(x.parents) ? x.parents : []), ...(Array.isArray(x.children) ? x.children : [])]);
    for (const p of Array.isArray(x.parents) ? x.parents : []) { const pp = personById(S, p); for (const c of Array.isArray(pp?.children) ? pp.children : []) ids.add(c); }
    ids.delete(x.id); return [...ids];
  };
  for (const [x, y] of [[a, b], [b, a]]) for (const id of kin(y)) { if (id === x.id) continue; const k = personById(S, id); if (k && noteFamily(S, x, k)) n++; }
  return n;
}

// ---------------------------------------------------------------- romance as the public may see it (Security 9, 11)
// The ONE way a citizen's romance reaches an API: an allow-list. Partner and crush (as the bonds already show them),
// crushWhy, engaged, married; identity only when the citizen chose to show it. Never taste, favColor, pastCrushes,
// divorcing, spark, affair, affairCool, trust, refusedBy, exes, pending, wronged or any answer.
const CRUSH_REASONS = new Set(['smart', 'gifted', 'looks', 'alike', 'opposite', 'respected', 'brave', 'warm', 'kind', 'there_for_me']);
const GENDERS = new Set(['woman', 'man', 'neither', 'unsaid']), LOVES = new Set(['women', 'men', 'anyone', 'unsaid']);
const plainId = (v: unknown) => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v) ? v : null);
const dayOf = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);
export function publicRomance(a: any): Record<string, unknown> | null {
  const r = a?.romance; if (!r || typeof r !== 'object') return null;
  const out: Record<string, unknown> = {};
  const partner = plainId(r.partner); if (partner) { out.partner = partner; if (dayOf(r.partnerSince) != null) out.partnerSince = r.partnerSince; }
  const crush = plainId(r.crush); if (crush) { out.crush = crush; if (CRUSH_REASONS.has(r.crushWhy)) out.crushWhy = r.crushWhy; }
  for (const k of ['engaged', 'married']) { const to = plainId(r[k]?.to); if (to) out[k] = { to, day: dayOf(r[k].day) }; }
  const id = r.identity; if (id && id.show === true && GENDERS.has(id.gender) && LOVES.has(id.loves)) out.identity = { gender: id.gender, loves: id.loves };
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------- the secret salt for draws (Security 5)
export const newSecret = () => crypto.randomBytes(32).toString('hex');
// a number in [0, 1) from the salt and the key (HMAC-SHA256): fixed for one salt and key, unknown without the salt
export function saltedDraw(salt: string, key: string): number {
  const h = crypto.createHmac('sha256', String(salt || '')).update(String(key)).digest();
  return h.readUIntBE(0, 6) / 2 ** 48;
}

// ---------------------------------------------------------------- love in numbers (P12, Security 10)
// The running totals the People box adds to (S.love.counts), copied when the day turns (S.love.yesterday); only that
// copy is published, national only, every number under LOVE_MIN replaced by null. Field names are fixed here.
export const LOVE_MIN = 3;
export const LOVE_SHAPE = {
  reasons: ['smart', 'gifted', 'looks', 'alike', 'opposite', 'respected', 'brave', 'warm', 'kind', 'there_for_me'], // P5b: warm, not outgoing
  proposals: ['asked', 'yes', 'notYet'], tempted: ['n', 'yes', 'away'], affairs: ['active', 'caught', 'confessed', 'endedQuietly'],
  forgiven: ['yes', 'no'], adoptions: ['asked', 'trials', 'official', 'ended', 'left'],
} as const;
const LOVE_FLAT = ['married', 'divorces', 'identityAsked'] as const;
const whole = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
export function emptyLove(): any {
  const c: any = {}; for (const [k, fields] of Object.entries(LOVE_SHAPE)) c[k] = Object.fromEntries(fields.map(f => [f, 0])); for (const k of LOVE_FLAT) c[k] = 0;
  return c;
}
// the counts in their fixed shape (anything else dropped)
export function cleanLove(c: any): any {
  const out = emptyLove();
  for (const [k, fields] of Object.entries(LOVE_SHAPE)) for (const f of fields) out[k][f] = whole(c?.[k]?.[f]);
  for (const k of LOVE_FLAT) out[k] = whole(c?.[k]);
  return out;
}
export function loveState(S: any) {
  const L = (S.love && typeof S.love === 'object') ? S.love : (S.love = { counts: emptyLove(), yesterday: null, day: S.day });
  L.counts = cleanLove(L.counts);
  return L;
}
// once a day (the day's turn): yesterday = the totals so far (with the affairs going on now, counted by the caller).
// The two affair numbers that could show one secret starting or ending (active, endedQuietly) move only once a week,
// on a day that is a multiple of 7 (Security run 1647): yesterday carries the week's copy and its day (affairsAsOf);
// before the first such day they read 0 (published as null)
// Security run 1666: every number that could point at one private event moves weekly: the affairs (active,
// endedQuietly), a trial adoption started or ended, the temptations and their outcomes, forgiveness after an affair.
export const LOVE_AFFAIRS_EVERY = 7;
export const LOVE_WEEKLY = { affairs: ['active', 'endedQuietly'], adoptions: ['trials', 'ended'], tempted: ['n', 'yes', 'away'], forgiven: ['yes', 'no'] } as const;
export function loveRoll(S: any, activeAffairs = 0): boolean {
  const L = loveState(S); if (L.day === S.day && L.yesterday) return false;
  L.counts.affairs.active = whole(activeAffairs);
  if (S.day % LOVE_AFFAIRS_EVERY === 0) {
    const values: any = {}; for (const [g, fields] of Object.entries(LOVE_WEEKLY)) values[g] = Object.fromEntries(fields.map(f => [f, whole(L.counts[g][f])]));
    L.weekly = { asOfDay: S.day - 1, values };
  }
  // an older save kept only the two affair numbers (affairsWeek): read as this week's copy of them
  const w = L.weekly && typeof L.weekly === 'object' ? L.weekly
    : L.affairsWeek && typeof L.affairsWeek === 'object' ? { asOfDay: L.affairsWeek.asOfDay, values: { affairs: { active: L.affairsWeek.active, endedQuietly: L.affairsWeek.endedQuietly } } } : null;
  const y: any = { ...cleanLove(L.counts), day: S.day - 1 };
  for (const [g, fields] of Object.entries(LOVE_WEEKLY)) for (const f of fields) y[g][f] = whole(w?.values?.[g]?.[f]);
  y.weeklyAsOf = w && Number.isInteger(w.asOfDay) ? w.asOfDay : null;
  L.yesterday = y; L.day = S.day;
  return true;
}
// what /api/state.love shows: yesterday's copy, numbers under LOVE_MIN as null; null before the first copy
export function publicLove(S: any): any {
  const Y = S?.love?.yesterday; if (!Y) return null;
  const c = cleanLove(Y), hide = (n: number) => (n >= LOVE_MIN ? n : null);
  const out: any = { day: whole(Y.day) };
  for (const [k, fields] of Object.entries(LOVE_SHAPE)) out[k] = Object.fromEntries(fields.map(f => [f, hide(c[k][f])]));
  for (const k of LOVE_FLAT) out[k] = hide(c[k]);
  // the day the weekly numbers (LOVE_WEEKLY) are from, on each of their groups; null before the first week's copy
  const asOf = Number.isInteger(Y.weeklyAsOf) ? Y.weeklyAsOf : Number.isInteger(Y.affairsAsOf) ? Y.affairsAsOf : null;
  for (const g of Object.keys(LOVE_WEEKLY)) out[g].asOfDay = asOf;
  return out;
}
