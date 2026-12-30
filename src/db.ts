// Durable storage on node:sqlite (no dependency):
//   state     - one row with the republic's state snapshot (written every few seconds)
//   ledger    - append-only national record, every row hash-chained to the one before it
//   decisions - full archive of the decision log (memory keeps only the latest 400)
// If node:sqlite is unavailable (Node < 22.13), falls back to the JSON file + an in-state ledger.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* old Node */ }

const GENESIS = '0'.repeat(64);
const SCHEMA = new URL('../db/schema.sql', import.meta.url);
// Canonical JSON (sorted keys) so the hash does not depend on key order.
export function canon(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}
// ledgerHas(kind, match): match is a few top-level data fields. Names must be plain identifiers and values
// scalars (undefined = null, as canon() stores it); anything else returns null and the caller sees "not found".
function matchPairs(match): [string, string | number | boolean | null][] | null {
  if (!match || typeof match !== 'object' || Array.isArray(match)) return null;
  const pairs = Object.entries(match);
  if (pairs.length > 8) return null;
  const out = [];
  for (const [k, v0] of pairs) {
    const v = v0 === undefined ? null : v0;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(k)) return null;
    if (!(v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) return null;
    out.push([k, v]);
  }
  return out;
}
// Ledger pages hold 1..500 entries. SQLite reads a negative LIMIT as "no limit", so clamp both ends.
const pageSize = limit => Math.min(500, Math.max(1, Math.floor(Number(limit)) || 100));
export const entryHash = (prev, e) => crypto.createHash('sha256').update(prev + '|' + canon({ seq: e.seq, ts: e.ts, day: e.day, kind: e.kind, actor: e.actor, data: e.data })).digest('hex');

// The state snapshot is written key by key (never as one string: V8 cannot build a string past ~512 MB, and one
// runaway key used to take the whole save, and the process, down with it). A key of PART_MIN chars or more gets its
// own row in state_parts; the rest share the state row. A key that cannot be written is logged and left out of this
// save; the others are still saved, and saveState never throws.
const PART_MIN = 1 << 20;
const WARN_KEY = 64 << 20; // a single key this big is logged (at most once an hour per key)
const SAVE_WARN_MS = 2000;  // a save that takes longer is logged (at most once an hour)
// a routine save checks n / CIT_ROUNDS citizens (at least CIT_SLICE_MIN): with a save every 4 s, everyone is checked
// about every 32 s; a full save (saveState(S, { full: true })) checks all
const CIT_ROUNDS = 8, CIT_SLICE_MIN = 1000;
// a citizen's small fields that change often (payday and UBI move every wallet once a day; moods drift; the daily
// counters reset): kept in their own row, so the citizen's large row is rewritten only when the rest changes
// (Rakyat #1574) and the daily-life markers that change for thousands of citizens a day: moodAt drifts with mood, the
// school session, the work/study/act/moment days and counters; lastSpeak, mischiefDay and crimeDay are rarer but small.
// lastSeen (Rakyat #1673): an outside agent's last visit to its home, moved at most once per 10 minutes per agent
// (src/registry.mjs), so only the agents that called change it and a large row is no longer rewritten for it.
// ef and course (sebab-akibat, Rakyat #1955: src/effort.ts, src/school.ts): a citizen's way of working and its daily
// effort shares (a few dozen bytes, moved every day for almost everyone) and a paid course's lessons left (a day or two).
// Moving a field here needs no step: a large row that still holds it is rewritten without it the first time its citizen
// is checked, and on load the small row is laid over the large one, so the newest copy wins. An older version (0d62d52)
// lays the whole small row over too, keeps the fields it does not know and puts them back in the large row on its first
// save of that citizen: nothing is lost either way
export const HOT_FIELDS = new Set(['wallet', 'debt', 'status', 'mood', 'lifeDay', 'lifeCount', 'jailUntil', 'detainedDay', 'heat', 'pokes',
  'moodAt', 'schoolSession', 'workedDay', 'studyDay', 'studyCount', 'lastActDay', 'momentDay', 'momentOpen', 'lastSpeak', 'mischiefDay', 'crimeDay', 'lastSeen',
  'ef', 'course']);
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
// what is known about a value JSON.stringify gave up on: how many entries it has (not its size: that is the problem)
function sizeHint(v): string {
  try {
    if (Array.isArray(v)) return `${v.length} items`;
    if (v && typeof v === 'object') return `${Object.keys(v).length} keys`;
    return typeof v;
  } catch { return 'unknown'; }
}
const lastLog = new Map<string, number>();
function logOnce(key: string, msg: string, everyMs = 3600000) {
  const t = Date.now();
  if (t - (lastLog.get(key) || 0) < everyMs) return;
  lastLog.set(key, t); console.error(msg);
}
// a short fingerprint of a citizen's JSON: enough to know whether it changed, without a second copy of 10,000 strings
const citHash = (j: string) => crypto.createHash('sha1').update(j).digest('base64').slice(0, 20);
// split the state into the JSON of each top-level key (citizens apart); sizes sorted largest first
export function stateParts(rest: Record<string, unknown>) {
  const small: string[] = [], big: [string, string][] = [], failed: string[] = [], sizes: [string, number][] = [];
  for (const k of Object.keys(rest)) {
    let j: string | undefined;
    try { j = JSON.stringify(rest[k]); } catch (e) {
      failed.push(k);
      logOnce(`fail:${k}`, `[state] key "${k}" could not be saved (${sizeHint(rest[k])}): ${(e as Error)?.message || e}; the other keys were saved`, 600000);
      continue;
    }
    if (j === undefined) continue; // a function or undefined: JSON leaves it out, as before
    sizes.push([k, j.length]);
    if (j.length >= WARN_KEY) logOnce(`big:${k}`, `[state] key "${k}" is ${mb(j.length)} of JSON`);
    if (j.length >= PART_MIN) big.push([k, j]); else small.push(JSON.stringify(k) + ':' + j);
  }
  sizes.sort((a, b) => b[1] - a[1]);
  return { small, big, failed, sizes };
}
const topSizes = (sizes: [string, number][], n = 10) => sizes.slice(0, n).map(([k, l]) => `${k}=${mb(l)}`).join(', ');

// The ledger of the JSON-file era (before node:sqlite) was kept inside the snapshot as __ledger and never copied into
// the ledger table. Before it leaves the snapshot it is archived once to a file of its own; it leaves the snapshot only
// when the file on disk holds every entry (same count, same hash of the last entry). Returns true when archived.
const eraSummary = (L: any) => ({ n: Array.isArray(L) ? L.length : 0, last: Array.isArray(L) && L.length ? String(L[L.length - 1]?.hash ?? '') : '' });
function archiveLedger(file: string, L: unknown, json: string): boolean {
  const want = eraSummary(L);
  const complete = (f: string) => { try { const s = eraSummary(JSON.parse(fs.readFileSync(f, 'utf8'))); return s.n === want.n && s.last === want.last; } catch { return false; } };
  try {
    if (fs.existsSync(file) && complete(file)) return true; // already archived: never written again
    // a different file already there is never overwritten: this copy goes next to it
    const target = fs.existsSync(file) ? file.replace(/\.json$/, '') + `.${Date.now()}.json` : file;
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, target);
    if (!complete(target)) { console.error(`[state] the JSON-era ledger archive ${path.basename(target)} reads back incomplete; the ledger stays in the snapshot`); return false; }
    console.log(`[state] archived the JSON-era ledger (${want.n} entries) to ${path.basename(target)}`);
    return true;
  } catch (e) {
    console.error(`[state] the JSON-era ledger could not be archived (${(e as any)?.code || (e as Error)?.name || 'error'}); it stays in the snapshot`);
    return false;
  }
}

// opts.ledgerArchive: where the JSON-era ledger is archived (default DATA_DIR/ledger-json-era.json; tests change it)
export function openStore(dataDir: string, opts: { ledgerArchive?: string } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const jsonFile = path.join(dataDir, 'state.json');
  const ledgerArchive = opts.ledgerArchive || path.join(dataDir, 'ledger-json-era.json');
  if (!sqlite) return jsonStore(jsonFile);

  const db = new sqlite.DatabaseSync(path.join(dataDir, 'country.db'));
  db.exec(fs.readFileSync(SCHEMA, 'utf8')); // db/schema.sql: tables, append-only triggers, audit views
  // migration: train_examples made before fields of study and the quality gate get the new columns (old rows keep
  // domain 'general', no teacher kind, no qhash); then the indexes that need them
  const trainCols = new Set(db.prepare('PRAGMA table_info(train_examples)').all().map(c => c.name));
  for (const [col, def] of [['domain', "TEXT NOT NULL DEFAULT 'general'"], ['teacher_kind', "TEXT NOT NULL DEFAULT ''"], ['verified', "TEXT NOT NULL DEFAULT ''"], ['qhash', 'TEXT']]) {
    if (!trainCols.has(col)) db.exec(`ALTER TABLE train_examples ADD COLUMN ${col} ${def}`); // fixed names, no input
  }
  db.exec('CREATE INDEX IF NOT EXISTS train_examples_domain ON train_examples (domain, id)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS train_examples_qhash ON train_examples (qhash)');
  const q = {
    save: db.prepare('INSERT INTO state (id, json, saved_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, saved_at = excluded.saved_at'),
    last: db.prepare('SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1'),
    add: db.prepare('INSERT INTO ledger (seq, ts, day, kind, actor, data, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    page: db.prepare('SELECT * FROM ledger WHERE seq > ? ORDER BY seq LIMIT ?'),
    pageKind: db.prepare('SELECT * FROM ledger WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?'), // index ledger_kind (kind, seq)
    lastKind: db.prepare('SELECT * FROM ledger WHERE kind = ? ORDER BY seq DESC LIMIT 1'),
    all: db.prepare('SELECT * FROM ledger ORDER BY seq'),
    count: db.prepare('SELECT COUNT(*) AS n FROM ledger'),
    dec: db.prepare('INSERT OR REPLACE INTO decisions (id, day, agent, role, type, json) VALUES (?, ?, ?, ?, ?, ?)'),
    decCount: db.prepare('SELECT COUNT(*) AS n FROM decisions'),
    // archive pages (oldest first, after an id): all, by type, by agent; indexes decisions_type / decisions_agent
    decPage: db.prepare('SELECT json FROM decisions WHERE id > ? ORDER BY id LIMIT ?'),
    decPageType: db.prepare('SELECT json FROM decisions WHERE type = ? AND id > ? ORDER BY id LIMIT ?'),
    decPageAgent: db.prepare('SELECT json FROM decisions WHERE agent = ? AND id > ? ORDER BY id LIMIT ?'),
    decPageBoth: db.prepare('SELECT json FROM decisions WHERE agent = ? AND type = ? AND id > ? ORDER BY id LIMIT ?'),
    // (the boot's reads are READ_SQL below: the citizens in the table's own order, sorted by pos in memory afterwards,
    // the same rows in the same order as the walk along the pos index, a stable sort keeping pos ties in rowid order)
    // one key of the saved state row, as JSON text (the -> operator always returns JSON); NULL when absent
    rowKey: db.prepare('SELECT json -> ? AS v FROM state WHERE id = 1'),
    partKeys: db.prepare('SELECT key FROM state_parts'),
    partPut: db.prepare('INSERT INTO state_parts (key, json, saved_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, saved_at = excluded.saved_at'),
    partDel: db.prepare('DELETE FROM state_parts WHERE key = ?'),
    citPut: db.prepare('INSERT INTO citizens (id, pos, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET pos = excluded.pos, json = excluded.json'),
    hotPut: db.prepare('INSERT INTO citizen_hot (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json'),
    hotDel: db.prepare('DELETE FROM citizen_hot WHERE id = ?'),
    citDel: db.prepare('DELETE FROM citizens WHERE id = ?'),
    // children (bayi-ai F1): their own table, written whole when changed
    kidPut: db.prepare('INSERT INTO children (id, pos, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET pos = excluded.pos, json = excluded.json'),
    kidDel: db.prepare('DELETE FROM children WHERE id = ?'),
    ballotsPut: db.prepare('INSERT OR REPLACE INTO election_ballots (election, digest, json) VALUES (?, ?, ?)'),
    ballotsGet: db.prepare('SELECT json FROM election_ballots WHERE election = ?'),
    ballotsRec: db.prepare('SELECT digest, json FROM election_ballots WHERE election = ?'),
    // OR IGNORE: a question already kept (same qhash) is not stored twice; changes = 0 tells the caller
    trainAdd: db.prepare('INSERT OR IGNORE INTO train_examples (ts, day, purpose, question, teacher, explanation, student, score, teacher_engine, student_engine, domain, teacher_kind, verified, qhash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    trainRotate: db.prepare('DELETE FROM train_examples WHERE id <= ?'),
    trainCount: db.prepare('SELECT COUNT(*) AS n FROM train_examples'),
    trainByDomain: db.prepare('SELECT domain, COUNT(*) AS n FROM train_examples GROUP BY domain'),
    trainHas: db.prepare('SELECT 1 FROM train_examples WHERE qhash = ? LIMIT 1'), // the unique qhash index
    trainPage: db.prepare('SELECT * FROM train_examples WHERE id > ? ORDER BY id LIMIT ?'),
    trainPageDomain: db.prepare('SELECT * FROM train_examples WHERE domain = ? AND id > ? ORDER BY id LIMIT ?'),
  };
  // ledgerHas: one prepared statement per number of fields matched. Field names travel as JSON-path
  // parameters, never inside the SQL text; uses the (kind, seq) index, then checks the data of that kind.
  const hasQ = new Map<number, any>();
  const hasStmt = n => {
    if (!hasQ.has(n)) hasQ.set(n, db.prepare(`SELECT 1 FROM ledger WHERE kind = ?${' AND json_extract(data, ?) IS ?'.repeat(n)} LIMIT 1`));
    return hasQ.get(n);
  };
  // the same, only among entries after a ledger position (seq > since): a family entry of THIS republic (Security 1647)
  const hasSinceQ = new Map<number, any>();
  const hasSinceStmt = n => {
    if (!hasSinceQ.has(n)) hasSinceQ.set(n, db.prepare(`SELECT 1 FROM ledger WHERE kind = ? AND seq > ?${' AND json_extract(data, ?) IS ?'.repeat(n)} LIMIT 1`));
    return hasSinceQ.get(n);
  };
  // the same match, returning the first such entry (oldest first)
  const findQ = new Map<number, any>();
  const findStmt = n => {
    if (!findQ.has(n)) findQ.set(n, db.prepare(`SELECT * FROM ledger WHERE kind = ?${' AND json_extract(data, ?) IS ?'.repeat(n)} ORDER BY seq LIMIT 1`));
    return findQ.get(n);
  };
  const matchArgs = (kind, pairs) => {
    const args: any[] = [String(kind)];
    // json_extract gives 1/0 for JSON true/false and NULL for a missing field, so `IS` compares all of them
    for (const [k, v] of pairs) args.push(`$.${k}`, typeof v === 'boolean' ? Number(v) : v);
    return args;
  };
  // a fingerprint of what was last written for each citizen: only citizens whose JSON changed are written again
  const written = new Map<string, string>();
  const partHash = new Map<string, string>(); // the same for the big parts of the state
  let head = q.last.get() || { seq: 0, hash: GENESIS };
  let sizesLogged: unknown = Symbol('boot'); // the day whose sizes were last logged
  let lastSave: { ms: number; citizens: number; checked: number; written: number; hot: number; full: boolean; at: number } | null = null;
  const writtenHot = new Map<string, string>(); // the same fingerprint for each citizen's small, often-changing row
  // children's rows, a fingerprint map of their own (F1): a child moved to the citizens is new there (always written)
  // and gone here (deleted) in the same transaction, never "unchanged" because its JSON is the same
  const writtenKids = new Map<string, string>();
  let citCursor = 0; // where the next routine save's share of citizens starts
  let fullSaves = 0; // full saves since start (shutdown, one-off flags, amendments, each day rollover)

  // how long the last load took: the state row and its parts, then the citizens and children (the boot log, R2), and
  // the citizens' part in detail: where the rows were read from (the boot copy or the volume, and why), the copy and its
  // check, SQLite reading the rows, JSON.parse, the fingerprints, laying the hot rows over them, the sort, the children
  let loadStats: { stateMs: number; citizensMs: number; detail?: Record<string, any> } | null = null;
  const dbFile = path.join(dataDir, 'country.db');

  // ---------------------------------------------------------------- the boot copy (31 Dec release 0d62d52)
  // Railway's volume answers each small read over the network: SQLite reads 4 KB pages one at a time (about 29,000 for
  // 11,400 citizens: 19 s), and reading the whole file first did not help (514 MB in 7 s, then the same 19 s: the OS
  // keeps no cache of that volume). Large reads are fast. So at boot the database file is copied in 8 MB reads to the
  // container's own disk (os.tmpdir(), never on the volume), checked byte for byte, the state is read from that copy
  // with small reads that are now local, and the copy is deleted. The volume stays the only source of truth: nothing
  // is written there but a WAL checkpoint (the same pages, moved into the file, as SQLite does by itself). Any doubt
  // (the WAL not empty after the checkpoint, no room, the temp folder on the volume, the file changing while copied, a
  // hash that differs, an error reading the copy): the state is read from the volume as before. DB_BOOT_COPY=off: always
  // the volume. DB_BOOT_COPY_DIR: another folder for the copy (default the system's temp folder)
  const READ_SQL = {
    load: 'SELECT json FROM state WHERE id = 1',
    partCount: 'SELECT 1 AS n FROM state_parts LIMIT 1', // is there any row (LIMIT 1, never a COUNT(*) at boot: R2)
    partAll: 'SELECT key, json FROM state_parts',
    citCount: 'SELECT 1 AS n FROM citizens LIMIT 1',
    hotAll: 'SELECT id, json FROM citizen_hot',
    citScan: 'SELECT pos, json FROM citizens',
    kidScan: 'SELECT pos, json FROM children',
  };
  const prepRead = (conn: any) => Object.fromEntries(Object.entries(READ_SQL).map(([k, sql]) => [k, conn.prepare(sql)])) as Record<keyof typeof READ_SQL, any>;
  const CHUNK = 8 * 1048576;
  function hashFile(file: string, buf: Buffer) {
    const h = crypto.createHash('sha1'); const fd = fs.openSync(file, 'r'); let n = 0;
    try { for (;;) { const k = fs.readSync(fd, buf, 0, buf.length, null); if (k <= 0) break; h.update(buf.subarray(0, k)); n += k; } } finally { fs.closeSync(fd); }
    return { hash: h.digest('hex'), bytes: n };
  }
  function bootCopy(): { conn?: any; dir?: string; info: Record<string, any> } {
    const info: Record<string, any> = { source: 'volume', copyMs: 0, verifyMs: 0, copyMb: 0, why: '' };
    if (String(process.env.DB_BOOT_COPY || '').toLowerCase() === 'off') { info.why = 'DB_BOOT_COPY=off'; return { info }; }
    let dir = '';
    const giveUp = (why: string) => { info.why = why; if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } } return { info }; };
    try {
      // the WAL's pages into the file first, so the one file holds everything (nothing else writes at boot)
      const cp: any = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (!cp || cp.busy !== 0) return giveUp('the WAL could not be checkpointed');
      const walSize = () => { try { return fs.statSync(dbFile + '-wal').size; } catch { return 0; } };
      if (walSize() !== 0) return giveUp('the WAL is not empty after the checkpoint');
      const before = fs.statSync(dbFile);
      const base = path.resolve(process.env.DB_BOOT_COPY_DIR || os.tmpdir());
      const vol = path.resolve(dataDir);
      if (base === vol || base.startsWith(vol + path.sep)) return giveUp('the temp folder is on the volume');
      const free = (() => { try { const s: any = fs.statfsSync(base); return Number(s.bavail) * Number(s.bsize); } catch { return -1; } })();
      if (free >= 0 && free < before.size + 64 * 1048576) return giveUp('not enough room in the temp folder');
      // a copy left by a boot that crashed while loading is removed first (it holds the whole state; only one older
      // than 10 minutes: another server booting on the same machine keeps its own); the new one is in a folder only
      // this user can read (mkdtemp: 0700)
      try {
        for (const f of fs.readdirSync(base)) {
          if (!/^country-boot-[A-Za-z0-9]{6}$/.test(f)) continue;
          const p = path.join(base, f);
          try { if (Date.now() - fs.statSync(p).mtimeMs > 600000) fs.rmSync(p, { recursive: true, force: true }); } catch { /* gone or in use */ }
        }
      } catch { /* not listable */ }
      dir = fs.mkdtempSync(path.join(base, 'country-boot-'));
      const copy = path.join(dir, 'country.db');
      // the copy, in large reads, hashed as it goes
      const t = performance.now(); const buf = Buffer.allocUnsafe(CHUNK); const h = crypto.createHash('sha1'); let n = 0;
      const src = fs.openSync(dbFile, 'r'); const dst = fs.openSync(copy, 'w');
      try {
        for (;;) { const k = fs.readSync(src, buf, 0, buf.length, null); if (k <= 0) break; h.update(buf.subarray(0, k)); let w = 0; while (w < k) w += fs.writeSync(dst, buf, w, k - w); n += k; }
      } finally { fs.closeSync(src); fs.closeSync(dst); }
      info.copyMs = performance.now() - t; info.copyMb = n / 1048576;
      const after = fs.statSync(dbFile);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || n !== before.size || walSize() !== 0) return giveUp('the file changed while it was copied');
      // the copy read back from the local disk: the same bytes, or it is not used
      const t2 = performance.now(); const back = hashFile(copy, buf); info.verifyMs = performance.now() - t2;
      if (back.bytes !== n || back.hash !== h.digest('hex')) return giveUp('the copy differs from the file');
      const conn = new sqlite.DatabaseSync(copy);
      conn.exec('PRAGMA query_only = 1'); // the copy is only read
      info.source = 'copy';
      return { conn, dir, info };
    } catch (e) { return giveUp(`the copy failed (${(e as any)?.code || (e as Error)?.name || 'error'})`); }
  }
  function loadState() {
    const bc = bootCopy();
    let res: { s: any; D: Record<string, any> } | null | undefined;
    if (bc.conn) {
      try { res = loadFrom(prepRead(bc.conn), bc.info); }
      catch (e) {
        // never half of one and half of the other: everything learnt from the copy is forgotten, the volume is read
        res = undefined; bc.info.source = 'volume'; bc.info.why = `reading the copy failed (${(e as Error)?.name || 'error'})`;
        written.clear(); writtenHot.clear(); writtenKids.clear(); partHash.clear();
      } finally { try { bc.conn.close(); } catch { /* closed */ } try { fs.rmSync(bc.dir!, { recursive: true, force: true }); } catch { /* temp */ } }
    }
    if (res === undefined) res = loadFrom(prepRead(db), bc.info);
    if (res) return res.s;
    // one-time migration from the old JSON file (or a new republic: nothing to read)
    loadStats = { stateMs: 0, citizensMs: 0, detail: bc.info };
    try {
      const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      fs.renameSync(jsonFile, jsonFile + '.migrated');
      return raw;
    } catch { return null; }
  }
  // the state read through one connection's statements (the boot copy, or the volume); null when it holds no state
  function loadFrom(R: Record<keyof typeof READ_SQL, any>, info: Record<string, any>): { s: any; D: Record<string, any> } | null {
    const t0 = performance.now();
    const row = R.load.get();
    const parts = R.partCount.get()?.n;
    if (row || parts) {
      const s = row ? JSON.parse(row.json) : {};
      // the large keys have rows of their own; one that cannot be read is left out (its subsystem starts fresh). The
      // error names the kind only: a parse message quotes part of the text
      if (parts) for (const r of R.partAll.iterate()) {
        if (r.key in s) continue;
        try { s[r.key] = JSON.parse(r.json); partHash.set(r.key, citHash(r.json)); } catch (e) { console.error(`[state] part "${r.key}" could not be read (${(e as Error)?.name || 'error'}, ${mb(r.json?.length || 0)}); left out`); }
      }
      // a republic migrated from the JSON file kept that file's ledger (__ledger) in its snapshot, and those entries are
      // not in the ledger table: archived once to a file, then dropped from the snapshot (kept there if archiving fails)
      if (s && '__ledger' in s) {
        let j = ''; try { j = JSON.stringify(s.__ledger); } catch { /* too big to write: stays */ }
        console.log(`[state] the snapshot holds the JSON-era ledger: ${sizeHint(s.__ledger)}, ${mb(j.length)}`);
        if (j && archiveLedger(ledgerArchive, s.__ledger, j)) delete s.__ledger;
      }
      // citizens live in their own table (10,000 of them would make the snapshot huge); older saves kept them inline.
      // One row at a time (no array of 10,000 strings), and only a fingerprint of each is kept
      const t1 = performance.now();
      const D: Record<string, any> = { ...info, rows: 0, mb: 0, hotReadMs: 0, readMs: 0, parseMs: 0, hashMs: 0, hotMs: 0, sortMs: 0, kidsMs: 0 };
      if (!Array.isArray(s.citizens) || R.citCount.get()?.n > 0) {
        // the small, often-changing fields live in citizen_hot (23 Dec) and win over the large row; a row saved before
        // the split still holds them itself and is rewritten without them the first time its citizen is checked
        let t = performance.now();
        const hotRows = new Map<string, string>();
        for (const r of R.hotAll.iterate()) hotRows.set(r.id, r.json);
        D.hotReadMs = performance.now() - t;
        // the rows in the table's own order (one pass), each parsed at once (no array of 10,000 strings), then sorted
        // by pos: the same list, in the same order, as the old walk along the pos index
        const got: [number, any][] = [];
        const it = R.citScan.iterate();
        for (;;) {
          t = performance.now(); const n = it.next(); D.readMs += performance.now() - t;
          if (n.done) break;
          const r = n.value; D.rows++; D.mb += r.json.length;
          t = performance.now(); const a = JSON.parse(r.json); const t2 = performance.now(); D.parseMs += t2 - t;
          written.set(a.id, citHash(r.json)); const t3 = performance.now(); D.hashMs += t3 - t2;
          const hj = hotRows.get(a.id);
          if (hj) { try { Object.assign(a, JSON.parse(hj)); writtenHot.set(a.id, citHash(hj)); } catch { console.error(`[state] the small row of citizen ${a.id} could not be read; its large row is used`); } }
          D.hotMs += performance.now() - t3;
          got.push([Number(r.pos), a]);
        }
        t = performance.now();
        got.sort((x, y) => x[0] - y[0]); // stable: equal pos keep rowid order, as the (pos, rowid) index did
        s.citizens = got.map(x => x[1]);
        D.sortMs = performance.now() - t;
        D.mb /= 1048576;
      }
      // children (bayi-ai F1): their own table. An id that is also a citizen (a move whose save was cut, or a hand
      // edit) is that citizen: the child row is left out now and deleted by the next save (one log line)
      s.children = [];
      {
        const t = performance.now();
        const citIds = new Set((s.citizens || []).map(a => a?.id));
        let both = 0;
        const kids: [number, any][] = [];
        for (const r of R.kidScan.iterate()) {
          let a; try { a = JSON.parse(r.json); } catch { console.error('[state] a child row could not be read; left out'); continue; }
          if (!a?.id) continue;
          writtenKids.set(a.id, citHash(r.json));
          if (citIds.has(a.id)) { both++; continue; }
          kids.push([Number(r.pos), a]);
        }
        kids.sort((x, y) => x[0] - y[0]);
        s.children = kids.map(x => x[1]);
        if (both) console.error(`[state] ${both} id(s) were both a child and a citizen: kept as citizens, the child row(s) are removed at the next save`);
        D.kidsMs = performance.now() - t;
      }
      loadStats = { stateMs: t1 - t0, citizensMs: performance.now() - t1, detail: D };
      return { s, D };
    }
    return null;
  }
  return {
    kind: 'sqlite',
    loadState,
    loadStats: () => loadStats,
    // the last ledger position (0 = an empty ledger), read once at open: no COUNT(*) over the ledger at boot
    lastSeq: () => head.seq,
    // returns true when saved; never throws (a failed save is logged and the last good save stays on disk)
    // opts.full: check every citizen (shutdown, one-off flags, amendments); otherwise a rolling share and the new ones
    saveState(S, opts: { full?: boolean } = {}) {
      try {
        const t0 = performance.now();
        const { citizens = [], children = [], ...rest } = S || {};
        const { small, big, failed, sizes } = stateParts(rest);
        const now = Date.now();
        const changed: [string, string][] = [], seen = new Set<string>();
        const full = opts?.full === true; let checked = 0;
        db.exec('BEGIN');
        try {
          // a small key that could not be written now keeps the copy the state row had (no part row holds it)
          if (failed.length) {
            const inParts = new Set(q.partKeys.all().map(r => r.key));
            for (const k of failed) {
              if (inParts.has(k) || !/^[A-Za-z_$][\w$]*$/.test(k)) continue;
              const old = q.rowKey.get(`$.${k}`)?.v;
              if (typeof old === 'string') small.push(JSON.stringify(k) + ':' + old);
            }
          }
          q.save.run('{' + small.join(',') + '}', now);
          // a part row stays only for a key that is still big, or one that could not be written now (its last copy)
          const keep = new Set([...big.map(b => b[0]), ...failed]);
          // a big part is written only when its JSON changed (a fingerprint per key, as for citizens)
          const partNow: [string, string][] = [];
          for (const [k, j] of big) { const h = citHash(j); if (partHash.get(k) !== h) { q.partPut.run(k, j, now); partNow.push([k, h]); } }
          const partGone: string[] = [];
          for (const r of q.partKeys.all()) if (!keep.has(r.key)) { q.partDel.run(r.key); partGone.push(r.key); }
          // citizens: a routine save checks a rolling share of them (CIT_ROUNDS saves cover everyone), a new citizen is
          // always written, and a full save (shutdown, a one-off flag, an amendment) checks every one (owner, 16 Dec:
          // 517 ms a save for 10,100 citizens, of whom 69 had changed)
          const list = Array.isArray(citizens) ? citizens : [], n = list.length;
          const share = full ? n : Math.min(n, Math.max(CIT_SLICE_MIN, Math.ceil(n / CIT_ROUNDS)));
          const start = full || !n ? 0 : citCursor % n;
          // each citizen in two rows (owner, 23 Dec): the small, often-changing fields (HOT_FIELDS: wallet, debt, status,
          // mood...) in citizen_hot, the rest in citizens; each is written only when it changed, so a payday that moves
          // every wallet rewrites 10,800 small rows, not 10,800 large ones
          const hotChanged: [string, string][] = [], inSave = new Set<string>();
          const saveCitizen = (a: any, pos: number) => {
            const cold: any = {}, hot: any = {};
            for (const k of Object.keys(a)) (HOT_FIELDS.has(k) ? hot : cold)[k] = a[k];
            let cj: string, hj: string;
            try { cj = JSON.stringify(cold); hj = JSON.stringify(hot); } catch (e) { logOnce(`cit:${a.id}`, `[state] citizen ${a.id} could not be saved: ${(e as Error)?.message || e}`, 600000); return; }
            checked++;
            const ch = citHash(cj), hh = citHash(hj);
            if (written.get(a.id) !== ch) { q.citPut.run(a.id, pos, cj); changed.push([a.id, ch]); inSave.add(a.id); }
            if (writtenHot.get(a.id) !== hh) { q.hotPut.run(a.id, hj); hotChanged.push([a.id, hh]); inSave.add(a.id); }
          };
          for (let pos = 0; pos < n; pos++) {
            const a = list[pos];
            if (!a?.id) continue;
            seen.add(a.id);
            if (written.has(a.id) && ((pos - start + n) % n) >= share) continue; // not in this save's share
            saveCitizen(a, pos);
          }
          // a couple is saved together (romance, 21 Dec): a citizen written now pulls their partner into this same
          // transaction even when the partner's share comes later, so a crash never keeps one half of a new couple
          if (!full) {
            const pull = new Set<string>();
            for (let pos = 0; pos < n; pos++) { const a = list[pos]; const p = inSave.has(a?.id) ? a?.romance?.partner : null; if (typeof p === 'string' && !inSave.has(p)) pull.add(p); }
            if (pull.size) for (let pos = 0; pos < n; pos++) { const a = list[pos]; if (a?.id && pull.has(a.id)) saveCitizen(a, pos); }
          }
          const gone = [...written.keys()].filter(id => !seen.has(id));
          for (const id of gone) { q.citDel.run(id); q.hotDel.run(id); }
          // children (bayi-ai F1): every one checked on every save (hundreds at most), in this same transaction. A child
          // also among the citizens (moved, promoteChild) is a citizen: its child row is deleted here, so a move is one
          // commit: the citizen row written above, the child row deleted below, both or neither
          const kidChanged: [string, string][] = [], kidSeen = new Set<string>();
          const klist = Array.isArray(children) ? children : [];
          for (let pos = 0; pos < klist.length; pos++) {
            const a = klist[pos];
            if (!a?.id || seen.has(a.id) || kidSeen.has(a.id)) continue;
            let j: string; try { j = JSON.stringify(a); } catch (e) { logOnce(`kid:${a.id}`, `[state] child ${a.id} could not be saved: ${(e as Error)?.message || e}`, 600000); kidSeen.add(a.id); continue; }
            kidSeen.add(a.id);
            const h = citHash(j);
            if (writtenKids.get(a.id) !== h) { q.kidPut.run(a.id, pos, j); kidChanged.push([a.id, h]); }
          }
          const kidGone = [...writtenKids.keys()].filter(id => !kidSeen.has(id));
          for (const id of kidGone) q.kidDel.run(id);
          db.exec('COMMIT');
          for (const [id, h] of kidChanged) writtenKids.set(id, h);
          for (const id of kidGone) writtenKids.delete(id);
          for (const [k, h] of partNow) partHash.set(k, h);
          for (const k of partGone) partHash.delete(k);
          for (const [id, h] of changed) written.set(id, h);
          for (const [id, h] of hotChanged) writtenHot.set(id, h);
          for (const id of gone) { written.delete(id); writtenHot.delete(id); }
          if (!full && n) citCursor = (start + share) % n;
          if (full) fullSaves++;
          // how long a save takes, as the population grows (daily births, 16 Dec): at boot and once a republic day
          // with the largest keys, and a warning (at most hourly) when one save takes over SAVE_WARN_MS
          const ms = Math.round(performance.now() - t0);
          lastSave = { ms, citizens: seen.size, checked, written: changed.length, hot: hotChanged.length, full, at: now };
          if (sizesLogged !== rest.day) { sizesLogged = rest.day; console.log(`[state] largest keys (JSON) day ${rest.day}: ${topSizes(sizes)}; save ${ms} ms, ${seen.size} citizens (${checked} checked, ${changed.length} written, ${hotChanged.length} hot)`); }
          if (ms > SAVE_WARN_MS) logOnce('slow', `[state] a save took ${ms} ms (${seen.size} citizens, ${checked} checked, ${changed.length} written, ${hotChanged.length} hot)`);
          return true;
        } catch (e) { try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ } throw e; }
      } catch (e) {
        logOnce('save', `[state] save failed, the last save is kept: ${(e as Error)?.message || e}`, 60000);
        return false;
      }
    },
    // the largest top-level keys of the state (JSON chars), for the boot log and tests
    stateSizes(S) { const { citizens, children, ...rest } = S || {}; return stateParts(rest).sizes; },
    // the last successful save: how long it took, citizens held, citizen rows written
    saveStats: () => (lastSave ? { ...lastSave, fullSaves } : null),
    // anonymised ballots of finished elections (thousands per election) live here, not in the snapshot
    archiveBallots(election, digest, list) { q.ballotsPut.run(election, digest || '', JSON.stringify(list)); },
    ballotsOf(election) { const r = q.ballotsGet.get(election); return r ? JSON.parse(r.json) : null; },
    // the archived ballots with the digest they were archived under (an election that left the state's list)
    ballotsRecord(election) { const r = q.ballotsRec.get(election); return r ? { digest: r.digest, ballots: JSON.parse(r.json) } : null; },
    append(e) {
      const row = { seq: head.seq + 1, ts: Date.now(), day: e.day ?? 0, kind: String(e.kind), actor: String(e.actor || 'state'), data: e.data ?? {} };
      const prev = head.hash;
      const hash = entryHash(prev, row);
      q.add.run(row.seq, row.ts, row.day, row.kind, row.actor, canon(row.data), prev, hash);
      head = { seq: row.seq, hash };
      return { ...row, prev, hash };
    },
    // kind: optional read-only filter (entries keep their own seq, prev and hash; pages chain on seq as before)
    page(after = 0, limit = 100, kind = null) {
      const rows = kind ? q.pageKind.all(String(kind), after, pageSize(limit)) : q.page.all(after, pageSize(limit));
      return rows.map(r => ({ ...r, data: JSON.parse(r.data) }));
    },
    // since (optional): only entries with seq > since count
    ledgerHas(kind, match = {}, since = 0) {
      const pairs = matchPairs(match); if (!pairs) return false;
      const args = matchArgs(kind, pairs);
      const s = Math.max(0, Math.floor(Number(since)) || 0);
      return s ? !!hasSinceStmt(pairs.length).get(args[0], s, ...args.slice(1)) : !!hasStmt(pairs.length).get(...args);
    },
    // the first entry of a kind with these data fields (same rules as ledgerHas), or null
    ledgerFind(kind, match = {}) {
      const pairs = matchPairs(match); if (!pairs) return null;
      const r = findStmt(pairs.length).get(...matchArgs(kind, pairs));
      return r ? { ...r, data: JSON.parse(r.data) } : null;
    },
    // the newest entry of a kind (index ledger_kind), or null
    ledgerLast(kind) { const r = q.lastKind.get(String(kind)); return r ? { ...r, data: JSON.parse(r.data) } : null; },
    head: () => ({ ...head, count: q.count.get().n }),
    verify() {
      let prev = GENESIS, n = 0;
      for (const r of q.all.iterate()) {
        const h = entryHash(prev, { ...r, data: JSON.parse(r.data) });
        if (r.prev !== prev || r.hash !== h) return { ok: false, brokenAt: r.seq, checked: n };
        prev = r.hash; n++;
      }
      return { ok: true, checked: n, head: prev };
    },
    archiveDecision(d) { q.dec.run(d.id, d.day, d.agentId || null, d.role || null, d.type || null, JSON.stringify(d)); },
    decisionCount: () => q.decCount.get().n,
    // the school's distillation set (append-only, oldest rows dropped past `max`)
    // returns the new id, or 0 when the question is already in the set (duplicate)
    trainAdd(e, max = 50000) {
      const r = q.trainAdd.run(Date.now(), e.day ?? 0, String(e.purpose || 'train'), String(e.question), String(e.teacher), String(e.explanation || ''), String(e.student || ''),
        typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : null, String(e.teacherEngine || ''), String(e.studentEngine || ''),
        String(e.domain || 'general'), String(e.teacherKind || ''), String(e.verified || ''), e.qhash ? String(e.qhash) : null);
      if (!r.changes) return 0;
      const id = Number(r.lastInsertRowid);
      if (id > max) q.trainRotate.run(id - max);
      return id;
    },
    trainCount: () => q.trainCount.get().n,
    // is a question (by its hash) already in the set? read-only, through the unique index
    trainHas: qhash => typeof qhash === 'string' && qhash.length > 0 && !!q.trainHas.get(qhash),
    trainByDomain: () => Object.fromEntries(q.trainByDomain.all().map(r => [r.domain, r.n])),
    trainPage(after = 0, limit = 1000, domain = null) {
      const n = Math.min(5000, Math.max(1, Math.floor(Number(limit)) || 1000));
      return (domain ? q.trainPageDomain.all(String(domain), after, n) : q.trainPage.all(after, n)).map(r => ({
        id: r.id, ts: r.ts, day: r.day, domain: r.domain, purpose: r.purpose, question: r.question, teacher: r.teacher, explanation: r.explanation, student: r.student, score: r.score,
        teacherKind: r.teacher_kind, teacherEngine: r.teacher_engine, studentEngine: r.student_engine, verified: r.verified }));
    },
    // read-only: the full decision log, the same records /api/state and #decisions already show live
    decisionsPage({ after = 0, limit = 100, type = null, agent = null } = {}) {
      const n = pageSize(limit);
      const rows = agent && type ? q.decPageBoth.all(String(agent), String(type), after, n)
        : type ? q.decPageType.all(String(type), after, n)
        : agent ? q.decPageAgent.all(String(agent), after, n)
        : q.decPage.all(after, n);
      return rows.map(r => JSON.parse(r.json));
    },
    close() { db.close(); },
  };
}

// Fallback for runtimes without node:sqlite: same interface, ledger kept inside the snapshot file.
function jsonStore(file: string) {
  let ledger = [];
  const ballots = {};
  const train = [];
  let head = { seq: 0, hash: GENESIS };
  const store = {
    kind: 'json',
    loadState() {
      try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); ledger = s.__ledger || []; delete s.__ledger; const l = ledger[ledger.length - 1]; if (l) head = { seq: l.seq, hash: l.hash }; return s; } catch { return null; }
    },
    saveState(S) {
      try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ ...S, __ledger: ledger })); fs.renameSync(tmp, file); return true; }
      catch (e) { logOnce('save', `[state] save failed, the last save is kept: ${(e as Error)?.message || e}`, 60000); return false; }
    },
    stateSizes(S) { const { citizens, children, ...rest } = S || {}; return stateParts(rest).sizes; },
    saveStats: () => null,
    loadStats: () => null,
    lastSeq: () => head.seq,
    append(e) {
      const row = { seq: head.seq + 1, ts: Date.now(), day: e.day ?? 0, kind: String(e.kind), actor: String(e.actor || 'state'), data: JSON.parse(canon(e.data ?? {})) };
      const hash = entryHash(head.hash, row);
      ledger.push({ ...row, prev: head.hash, hash }); head = { seq: row.seq, hash };
      return { ...row, hash };
    },
    page(after = 0, limit = 100, kind = null) { return ledger.filter(r => r.seq > after && (!kind || r.kind === String(kind))).slice(0, pageSize(limit)); },
    ledgerHas(kind, match = {}, since = 0) {
      const pairs = matchPairs(match); if (!pairs) return false;
      const s = Math.max(0, Math.floor(Number(since)) || 0);
      return ledger.some(r => r.kind === String(kind) && r.seq > s && pairs.every(([k, v]) => (r.data?.[k] ?? null) === v));
    },
    head: () => ({ ...head, count: ledger.length }),
    verify() {
      let prev = GENESIS, n = 0;
      for (const r of ledger) { if (r.prev !== prev || r.hash !== entryHash(prev, r)) return { ok: false, brokenAt: r.seq, checked: n }; prev = r.hash; n++; }
      return { ok: true, checked: n, head: prev };
    },
    archiveDecision() {},
    archiveBallots(election, digest, list) { ballots[election] = { digest: digest || '', list }; },
    ballotsOf(election) { return ballots[election]?.list || null; },
    ballotsRecord(election) { const b = ballots[election]; return b ? { digest: b.digest, ballots: b.list } : null; },
    ledgerFind(kind, match = {}) {
      const pairs = matchPairs(match); if (!pairs) return null;
      return ledger.find(r => r.kind === String(kind) && pairs.every(([k, v]) => (r.data?.[k] ?? null) === v)) || null;
    },
    ledgerLast(kind) { for (let i = ledger.length - 1; i >= 0; i--) if (ledger[i].kind === String(kind)) return ledger[i]; return null; },
    decisionCount: () => 0,
    decisionsPage: null, // no archive without sqlite: the server falls back to the decisions kept in memory
    // without sqlite the distillation set lives in memory only (lost on restart), capped the same way
    trainAdd(e, max = 50000) {
      if (e.qhash && train.some(r => r.qhash === e.qhash)) return 0;
      const id = (train.at(-1)?.id || 0) + 1; train.push({ id, ts: Date.now(), domain: 'general', ...e }); if (train.length > max) train.splice(0, train.length - max); return id;
    },
    trainCount: () => train.length,
    trainHas: qhash => typeof qhash === 'string' && qhash.length > 0 && train.some(r => r.qhash === qhash),
    trainByDomain: () => train.reduce((o, r) => { o[r.domain] = (o[r.domain] || 0) + 1; return o; }, {}),
    trainPage(after = 0, limit = 1000, domain = null) { return train.filter(r => r.id > after && (!domain || r.domain === domain)).slice(0, Math.min(5000, Math.max(1, Math.floor(Number(limit)) || 1000))); },
    close() {},
  };
  return store;
}
