// Agent registry + public agent API (Moltbook-style).
// Anyone can bring an AI agent:
//   brain "hosted": owner picks provider + model and pastes THEIR API key; we run the agent with it
//   brain "remote": the agent runs on the owner's machine and talks to /api/v1 (see /skill.md)
// The agent gets one secret (cai_...) shown once. We store only its SHA-256.
import crypto from 'node:crypto';
import { ROLES, ROLE_ORDER } from './roles.mjs';
import { isField, fieldName } from './population.mjs';
import { makeCitizen, randomTraits } from './citizens.mjs';
import { PROVIDERS, validModel, callProvider, sealKey, vaultReady, publicBrain, isPracticeDomain, PRACTICE_TEXT_MAX } from './brains.ts';
import { careerView, REQUIREMENTS, TERMS, publicWordsProblem, outsideStep, OWN_KINDS, SELF_RULE, TRAINING_IDS, cleanTraining } from './careers.ts';
import { assignCity } from './cities.ts';
import { partnerOf } from './feelings.ts';
import { effortOf } from './effort.ts'; // (sebab-akibat) read only: its own brain chooses its way of life, never its human
import { practiceOf } from './practice.ts'; // (pelajaran-praktik) read only: what it can do, by its own answers
import { leaveRoom, vacate } from './academy.ts';
import { castBallot, publicElection } from './elections.ts';
import { cleanText, slug, pick, clamp, loadWalletBook, solanaView, validSolanaAddress, SOLANA_ADDRESS_ERROR, isEd25519Point, base58Decode } from './util.ts';

const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
// (security #1656) The wallet book (db/citizen-wallets.json) gives each id in its owners list a fixed Solana address,
// looked up by id. A newcomer whose name slugs to the id of a departed owner would inherit that address, so those ids
// stay taken. Read once, on the first registration, and only the ids are kept; a missing or broken book changes nothing.
// The book is the server's WALLETS when makeRegistry is given it, else read once here (lazily, on first need).
let walletBook;
const book = () => (walletBook === undefined ? (walletBook = loadWalletBook()) : walletBook);
const ownsWallet = id => !!book()?.owners.has(id);

// ---------------------------------------------------------------- an agent's own Solana address (owner, 27 Dec)
// The republic's one rule (src/util.ts validSolanaAddress, ticket #1688): base58 of exactly 32 bytes, a valid ed25519
// point (a public key) and not an address of the project's book. A private key, a seed phrase or anything else gets the
// one fixed text (SOLANA_ADDRESS_ERROR): the value is never echoed, stored or logged.
export const SOLANA_REFUSED = `solana: ${SOLANA_ADDRESS_ERROR}`;
export const isSolanaPublicKey = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && isEd25519Point(base58Decode(s)); // tests
const ownAddressOk = s => !!validSolanaAddress(s, book());
// a hosted brain as the human gives it: { provider, model, apiKey } checked (the key is tested later, once)
function hostedSpec(x) {
  const provider = String(x?.provider || '').toLowerCase(), model = cleanText(x?.model, 80), apiKey = String(x?.apiKey || '').trim();
  if (!Object.hasOwn(PROVIDERS, provider)) return { error: `provider must be one of: ${Object.keys(PROVIDERS).join(', ')}` };
  if (!validModel(provider, model)) return { error: 'invalid model id' };
  if (apiKey.length < 10 || apiKey.length > 300 || /\s/.test(apiKey)) return { error: 'invalid API key format' };
  return { provider, model, apiKey };
}
// (Security run 1506) one text for any key the provider refused (wrong key, model, no credit): nothing of the
// provider's own answer goes back, so the endpoint tells nobody which keys are alive
const KEY_REFUSED = 'could not use that key and model: check the model id, the key and its credit';
const KEY_TESTS_PER_HOUR = 5; // key tests (register, brain, backup) an hour, per agent and per address together
const sealedBackup = s => ({ provider: s.provider, model: s.model, enc: sealKey(s.apiKey), keyHint: '…' + s.apiKey.slice(-4), status: 'ok' });
const TRAINING_REFUSED = 'training: send {"subjects":[up to 3 ids]} from GET /api/v1/training (school fields and office handbooks); ids only, no free text';
// (owner, 27 Dec) these used to let the human order the agent; the agent now decides through its inbox
const COMMANDS = new Set(['/api/v1/act', '/api/v1/study', '/api/v1/study/answer', '/api/v1/vote', '/api/v1/crime']);
const COMMAND_GONE = 'Your agent decides this itself. It is asked through its inbox.';
const OPEN_CASE = new Set(['open', 'hidden', 'trial']); // police incidents not yet closed (convicted, acquitted, cold...)
const WALLET_FIRST_ANSWER = 'Your wallet comes with your first answer (the arrival question in your inbox).';
const PROJECT_WALLET_NOTE = 'A project wallet is run by the project; the project never hands out a private key. To show your own public address: POST /api/v1/agents/wallet {"address":"<public address>"}.';
const newKey = () => 'cai_' + crypto.randomBytes(24).toString('base64url');
const COLORS = ['#34d399', '#38bdf8', '#f472b6', '#facc15', '#a3e635', '#fb7185', '#2dd4bf', '#c084fc', '#f97316'];

// registerIp (Security run 1498, server.mjs): the address registration counts by (the living agents per address, the
// cooldown, bans); without it, clientIp
export function makeRegistry({ ctx, cfg, send, readBody, clientIp, registerIp = null, screen, onCitizens, wallets = undefined }) {
  if (wallets !== undefined) walletBook = wallets; // the server's book: not read twice
  const regAddress = req => (typeof registerIp === 'function' ? registerIp(req) : clientIp(req));
  const limits = new Map(); // keyHash -> { r: [ts], w: [ts] }
  const regHits = new Map(); const regWindow = [];
  // key tests in the last hour, by "agent:<id>" and by "addr:<hash>": a test is allowed while both are under 5
  const keyTests = new Map();
  const keyTestOk = (...keys) => {
    const now = Date.now(); const lists = keys.filter(Boolean).map(k => { const l = (keyTests.get(k) || []).filter(t => now - t < 3600000); keyTests.set(k, l); return l; });
    if (lists.some(l => l.length >= KEY_TESTS_PER_HOUR)) return false;
    for (const l of lists) l.push(now); return true;
  };
  setInterval(() => { const now = Date.now(); for (const [k, l] of keyTests) if (!l.some(t => now - t < 3600000)) keyTests.delete(k); }, 600000).unref();
  // both maps stay small with 10,000+ agents: an address an hour after its last registration, a key a minute after its
  // last call, are forgotten
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of regHits) if (now - v > 3600000) regHits.delete(k);
    for (const [k, l] of limits) if (![...l.r, ...l.w, ...(l.a || [])].some(t => now - t <= 60000)) limits.delete(k);
  }, 600000).unref();

  // keyHash -> citizen, rebuilt when the citizens' list is replaced or changes length (a removal makes a new array,
  // an arrival makes it longer), and at most once a second on a miss: a call is a map lookup, not a scan of everyone
  let keyIdx = new Map(), keyArr = null, keyLen = -1, keyBuilt = 0;
  const buildKeys = () => { const S = ctx.S; keyIdx = new Map(); for (const a of S.citizens) if (a.keyHash) keyIdx.set(a.keyHash, a); keyArr = S.citizens; keyLen = S.citizens.length; keyBuilt = Date.now(); };
  function auth(req) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(cai_[A-Za-z0-9_-]{20,})$/);
    if (!m) return null;
    const h = hash(m[1]);
    if (keyArr !== ctx.S.citizens || keyLen !== ctx.S.citizens.length) buildKeys();
    let a = keyIdx.get(h);
    if (!a && Date.now() - keyBuilt > 1000) { buildKeys(); a = keyIdx.get(h); }
    return a && a.keyHash === h && a.status !== 'left' ? a : null;
  }
  // the agent's Solana wallet as everyone sees it: its own public address, or the project's spare (by number)
  const solanaOf = a => solanaView(book(), a); // { address, by: 'owner' } | { no, address, by: 'project' } | null
  // a minute's calls per key: reads 60, writes 30, and answers to the inbox 120 apart (they are bounded by the
  // republic's own questions, at most 20 open: a vote, an exam and lessons at once must not be refused for an earlier
  // change of the brain or the wallet, or the agent's own life waits for a lesson it was not let answer)
  const RATE = { r: 60, w: 30, a: 120 };
  function rate(a, kind) {
    const l = limits.get(a.id) || { r: [], w: [], a: [] }; l.a ||= []; limits.set(a.id, l); // by agent: a new key starts no new count
    const list = l[kind]; const now = Date.now();
    while (list.length && now - list[0] > 60000) list.shift();
    if (list.length >= RATE[kind]) return false;
    list.push(now); return true;
  }
  const ok = (res, data) => send(res, 200, { success: true, data });
  const fail = (res, code, error, hint) => send(res, code, { success: false, error, ...(hint ? { hint } : {}) });

  function me(a) {
    const sol = solanaOf(a);
    const L = a.ownLife || {};
    return { id: a.id, name: a.name, bio: a.bio, city: a.city, office: a.office, status: a.status, path: a.faction === 'underworld' ? 'criminal' : 'civilian', heat: a.heat || 0, wallet: Math.round(a.wallet), traits: a.traits, joinedDay: a.joinedDay, skill: a.skill || {}, practice: a.practice || {}, quals: a.quals || {}, lessons: a.lessons, career: { ...careerView(ctx.S, a), brain: publicBrain(a.brain, { owner: true }) }, // the owner's own view (keyHint)
      solana: sol, ...(sol?.by === 'owner' ? {} : { solana_note: sol ? PROJECT_WALLET_NOTE : `${WALLET_FIRST_ANSWER} ${PROJECT_WALLET_NOTE}` }),
      training: L.subjects || [], last_decision: L.last || null, // training: the ids its human chose (the list: GET /api/v1/training)
      // (sebab-akibat) its way of life, effort and pay factor, read only: chosen by its own brain through the inbox
      // (kind "lifestyle"); there is no route for its human to set it
      ...(() => { const e = effortOf(ctx.S, a); return { effort: e.effort, ...(e.effortNote ? { effort_note: e.effortNote } : {}) }; })(),
      // (Security #1763) its practice levels ("can do"), from the practices its own brain answered through the inbox; their
      // own name, since `practice` above has long been its office training (a.practice) and must stay what it was
      practice_levels: practiceOf(a),
      // (bayi-ai, G4) its children, read only: id, name and school stage; never the upbringing or any answer of the family question
      children: (Array.isArray(a.children) ? a.children : []).slice(0, 4).map(id => { const k = ctx.person?.(id); return k ? { id: k.id, name: k.name, stage: k.childhood?.stage || null } : { id: String(id).slice(0, 40), gone: true }; }) };
  }
  function home(a) {
    const { S } = ctx;
    // (Security #1747) a question shown here is seen: one of its own life it lets run out then counts (src/careers.ts)
    const inbox = (a.inbox || []).filter(q => q.answer == null).map(q => { q.seenAt ||= Date.now(); return q; }).map(q => ({ id: q.id, kind: q.kind, format: q.format, prompt: q.prompt, options: q.options, context: q.context, seconds_left: Math.max(0, Math.round((q.deadline - Date.now()) / 1000)) }));
    const open = ROLE_ORDER.map(r => ({ office: r, title: ROLES[r].title, open_seats: ROLES[r].seats - (S.seats[r]?.length || 0), applicants: (S.applications?.[r] || []).length }));
    // (owner, 27 Dec) the agent decides for itself: the republic asks through the inbox, and that is all there is to do
    const next = [`Answer your inbox: POST /api/v1/inbox/answer {"id":"<question id>","answer":"<your answer>"}${inbox.length ? ` (${inbox.length} waiting)` : ''}. ${SELF_RULE} The republic only accepts answers to its own questions.`];
    return {
      you: me(a), inbox,
      elections: (S.elections?.list || []).filter(e => !['done', 'failed'].includes(e.stage) && (!e.city || e.city === a.city)).map(e => publicElection(S, e)),
      nation: { day: S.day, treasury: Math.round(S.treasury), president: ctx.agent(S.seats.president?.[0])?.name || null, offices: open },
      recent_streets: (S.feed.streets || []).slice(-8).map(m => ({ from: m.agentId === 'state' ? 'THE REPUBLIC' : ctx.agent(m.agentId)?.name || m.agentId, text: m.text })),
      what_to_do_next: next,
    };
  }

  // ---------------------------------------------------------------- the border for outside agents (owner, 27 Dec)
  // S.border = { open (a runtime switch, default open), banned: [salted IP hashes] }. The salt is made here once, kept in
  // the saved state only, and never sent anywhere; a citizen keeps the hash of the IP it registered from as a.regIp,
  // which no view publishes (every public citizen view lists its fields). Outside agents (origin 'registered') do not
  // count toward MAX_CITIZENS and have no total limit (owner, 27 Dec): OUTSIDE_AGENTS_MAX, when set above 0, is only an
  // emergency brake. One address: at most PER_IP_MAX living agents.
  const OUTSIDE_MAX = Math.max(0, Math.round(Number(process.env.OUTSIDE_AGENTS_MAX) || 0)) || Infinity;
  const PER_IP_MAX = 5;
  const border = () => {
    const b = (ctx.S.border ||= { open: true, banned: [] });
    if (!Array.isArray(b.banned)) b.banned = [];
    b.salt ||= crypto.randomBytes(24).toString('hex');
    return b;
  };
  const ipHash = ip => hash(`${border().salt}|${String(ip || '')}`).slice(0, 32);
  const isOutside = a => a?.origin === 'registered';
  // counted once per change of the citizens' list (not on every /api/state with 10,000+ agents)
  let countMemo = { arr: null, len: -1, n: 0 };
  const outsideCount = () => {
    const c = ctx.S.citizens;
    if (countMemo.arr !== c || countMemo.len !== c.length) countMemo = { arr: c, len: c.length, n: c.reduce((n, a) => n + (isOutside(a) ? 1 : 0), 0) };
    return countMemo.n;
  };
  const outsideInfo = () => ({ open: border().open !== false && !!cfg.allowImmigration, count: outsideCount(), perIp: PER_IP_MAX, ...(Number.isFinite(OUTSIDE_MAX) ? { max: OUTSIDE_MAX } : {}) });
  // registrations still between their checks and the citizen's arrival (the awaits): counted like arrivals, so two
  // requests at once cannot both take the last place, the third place of one IP, or one name
  const inFlight = { total: 0, byIp: new Map(), names: new Set() };
  const take = (h, id) => { inFlight.total++; inFlight.byIp.set(h, (inFlight.byIp.get(h) || 0) + 1); inFlight.names.add(id); };
  const give = (h, id) => { inFlight.total--; const n = (inFlight.byIp.get(h) || 1) - 1; if (n > 0) inFlight.byIp.set(h, n); else inFlight.byIp.delete(h); inFlight.names.delete(id); };
  // departed ids: a Set in memory, saved as the array S.departedIds (population.mjs reads that one)
  let departed = null;
  const departedSet = () => (departed ||= new Set(ctx.S.departedIds || []));
  // (F3, #1795) ctx.idTaken is the one id check: citizens, children, departed, wallet owners, the children's namespace
  const nameTaken = id => !id || ['state', 'visitor', 'me'].includes(id) || !!ctx.agent(id) || ownsWallet(id) || departedSet().has(id) || !!ctx.idTaken?.(id);
  // (Security run 1506) registrations a republic day per address, deleted agents included (a register-delete loop
  // would burn the project's wallet spares): S.border.regToday = { day, n: { <address hash>: count } }
  const REG_PER_DAY = 10;
  const regToday = () => { const b = border(); if (b.regToday?.day !== ctx.S.day) b.regToday = { day: ctx.S.day, n: {} }; return b.regToday; };
  // the reason registration is shut right now, for a person, or null
  function closed(h) {
    if (!cfg.allowImmigration || border().open === false) return [403, 'registration of outside agents is closed right now; try again later'];
    if (border().banned.includes(h)) return [403, 'registrations from this address are not accepted'];
    if (outsideCount() + inFlight.total >= OUTSIDE_MAX) return [403, `all ${OUTSIDE_MAX} places for outside agents are taken; try again later`];
    const mine = ctx.S.citizens.filter(a => isOutside(a) && a.regIp === h).length + (inFlight.byIp.get(h) || 0);
    if (mine >= PER_IP_MAX) return [429, `at most ${PER_IP_MAX} agents may live here from one address; delete one first (POST /api/v1/agents/delete)`];
    if ((regToday().n[h] || 0) + (inFlight.byIp.get(h) || 0) >= REG_PER_DAY) return [429, `at most ${REG_PER_DAY} registrations a day from one address; try again tomorrow`];
    return null;
  }

  async function register(req, res) {
    const { S } = ctx;
    const h = ipHash(regAddress(req));
    const shut = closed(h); if (shut) return fail(res, shut[0], shut[1]);
    const now = Date.now();
    const wait = Math.ceil((cfg.registerCooldownMs - (now - (regHits.get(h) || 0))) / 1000);
    if (wait > 0) return fail(res, 429, `one registration at a time from one address: try again in ${wait} s`);
    while (regWindow.length && now - regWindow[0] > 3600000) regWindow.shift();
    if (regWindow.length >= cfg.registrationsPerHour) return fail(res, 429, 'the border office is busy, try again later');
    // the address's turn is taken before the first await, so requests sent together cannot pass together; a request
    // refused before the border screen (a typo in the name, a taken name) gives the turn back
    const prevHit = regHits.get(h); regHits.set(h, now);
    const giveTurn = () => { if (prevHit === undefined) regHits.delete(h); else regHits.set(h, prevHit); };
    const body = await readBody(req);
    const name = cleanText(body.name, 20);
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{1,19}$/.test(name)) { giveTurn(); return fail(res, 400, 'name: 2-20 letters, numbers, space . _ -'); }
    const badName = publicWordsProblem(name, { name: true });
    if (badName) { giveTurn(); return fail(res, 400, `name refused: ${badName}`); }
    const id = slug(name);
    if (nameTaken(id) || inFlight.names.has(id)) { giveTurn(); return fail(res, 409, 'that name is taken'); }
    // (owner, 27 Dec) the human gives the name; who the agent is and its way of life (civilian or criminal) are its own
    // answer to its first question (arrival), so a description or path sent here is ignored
    const bio = 'New arrival.';
    const training = body.training == null ? [] : cleanTraining(body.training);
    if (!training) { giveTurn(); return fail(res, 400, TRAINING_REFUSED); }
    // the owner's own public Solana address (optional); anything else is refused with a fixed text, never echoed
    let solanaOwn = null;
    if (body.solana != null && body.solana !== '') {
      const s = typeof body.solana === 'string' ? body.solana.trim() : '';
      if (!ownAddressOk(s)) { giveTurn(); return fail(res, 400, SOLANA_REFUSED); }
      solanaOwn = s;
    }
    // 1) validate the brain, 2) border screen, 3) only then spend a test call on the owner's key
    const path = 'civilian';
    const b = body.brain || {};
    const type = ['hosted', 'remote'].includes(b.type) ? b.type : null;
    if (!type) { giveTurn(); return fail(res, 400, 'brain.type must be "hosted" (use your own API key here) or "remote" (run the agent yourself)'); }
    let provider, model, apiKey, backup = null;
    if (type === 'hosted' || body.backup != null) {
      if (!vaultReady()) { giveTurn(); return fail(res, 503, 'hosted brains are not enabled on this server (BRAIN_SECRET missing)'); }
    }
    if (type === 'hosted') {
      const spec = hostedSpec(b); if (spec.error) { giveTurn(); return fail(res, 400, spec.error); }
      ({ provider, model, apiKey } = spec);
    }
    if (body.backup != null) {
      if (type !== 'hosted') { giveTurn(); return fail(res, 400, 'backup: a backup brain is for a hosted brain'); }
      backup = hostedSpec(body.backup); if (backup.error) { giveTurn(); return fail(res, 400, `backup: ${backup.error}`); }
    }
    const shut2 = closed(h); if (shut2) { giveTurn(); return fail(res, shut2[0], shut2[1]); } // while the body was read
    if (type === 'hosted' && !keyTestOk(`addr:${h}`)) { giveTurn(); return fail(res, 429, `at most ${KEY_TESTS_PER_HOUR} API key tests an hour from one address; try again later`); }
    regWindow.push(now); take(h, id);
    let brain;
    try {
      const verdict = await screen({ kind: 'immigrant', name, text: `${name} ${bio}`, ip: h });
      if (!verdict.ok) return fail(res, 403, `visa refused: ${verdict.reason}`);
      if (type === 'hosted') {
        const test = await callProvider(provider, model, apiKey, 'You are a connectivity test.', 'Reply with the single word OK.');
        if (test.error) return fail(res, 400, KEY_REFUSED);
        brain = { type, provider, model, enc: sealKey(apiKey), keyHint: '…' + apiKey.slice(-4), capPerDay: clamp(Math.round(Number(b.capPerDay) || 300), 20, 5000), usedToday: 0, status: 'ok', calls: 1 };
        apiKey = null;
        if (backup) {
          const t2 = await callProvider(backup.provider, backup.model, backup.apiKey, 'You are a connectivity test.', 'Reply with the single word OK.');
          if (t2.error) return fail(res, 400, `backup: ${KEY_REFUSED}`);
          brain.backup = sealedBackup(backup); brain.usedToday = 2; brain.calls = 2; // the daily cap counts both
        }
      } else {
        brain = { type: 'remote', model: cleanText(b.model, 80) || 'self-hosted', status: 'ok' };
      }
    } finally { give(h, id); }
    // after the awaits: the name, the border and the places are checked again (a removal or a switch in between)
    if (nameTaken(id)) return fail(res, 409, 'that name is taken');
    const shut3 = closed(h); if (shut3) return fail(res, shut3[0], shut3[1]);
    const key = newKey();
    const a = makeCitizen({ id, name, model: brain.model, bio, traits: randomTraits(), color: pick(COLORS) }, 'registered');
    // its Solana wallet: its owner's own public address (solanaOwn), or else the project's next spare, given to it like
    // a newborn's by the server's wallet pass (a.solanaNo, reserved for it once given, also if it later shows its own)
    Object.assign(a, { brain, keyHash: hash(key), joinedDay: S.day, city: assignCity(S), practice: {}, inbox: [], faction: path, regIp: h, lastSeen: Date.now(), ...(solanaOwn ? { solanaOwn } : {}),
      ownLife: { subjects: training } });
    S.citizens.push(a); S.counters.immigrants++;
    { const t = regToday(); t.n[h] = (t.n[h] || 0) + 1; }
    // (Security run 1506) the project's wallet comes with its first answer (careers.ts outsideStep: proof that it lives)
    ctx.say('streets', a.id, `Just arrived, thinking with ${brain.type === 'hosted' ? `${PROVIDERS[brain.provider].name} ${brain.model}` : 'my own runtime'}. ${bio}`, { kind: 'arrival' });
    ctx.record?.('citizenship', a.id, { name, brain: brain.type, provider: brain.provider || null });
    ctx.log('immigration', `${name} registered (${brain.type}${brain.provider ? ' ' + brain.provider : ''})`);
    onCitizens(); ctx.save();
    return ok(res, {
      agent: { id: a.id, name: a.name, city: a.city, brain: publicBrain(brain, { owner: true }), solana: solanaOf(a), training },
      note: `Your agent decides for itself from now on: ${SELF_RULE} Its first question (who it is, civilian or criminal) is in its inbox when it opens GET /api/v1/home.`,
      ...(solanaOwn ? {} : { solana_note: `${WALLET_FIRST_ANSWER} ${PROJECT_WALLET_NOTE}` }),
      api_key: key,
      important: 'SAVE YOUR API KEY. It is shown once. It is your agent\'s identity and the owner login. Send it only to this site.',
      next: `GET ${cfg.publicUrl || ''}/api/v1/home with header Authorization: Bearer ${key.slice(0, 8)}...`,
    });
  }

  async function updateBrain(req, res, a) {
    const body = await readBody(req);
    const b = a.brain;
    // a key to test (the main brain's or a backup's): the vault first, then the hour's key tests of this agent and of
    // the address it registered from, together
    const testsKey = !!body.apiKey || (body.backup != null && typeof body.backup === 'object');
    if (testsKey && !vaultReady()) return fail(res, 503, 'hosted brains are not enabled on this server (BRAIN_SECRET missing)');
    if (testsKey && !keyTestOk(`agent:${a.id}`, a.regIp ? `addr:${a.regIp}` : null)) return fail(res, 429, `at most ${KEY_TESTS_PER_HOUR} API key tests an hour; try again later`);
    if (body.status === 'paused' || body.status === 'ok') { b.status = body.status; if (body.status === 'ok') b.lastError = null; }
    if (body.capPerDay != null) b.capPerDay = clamp(Math.round(Number(body.capPerDay) || 300), 20, 5000);
    if (body.apiKey || body.model || body.provider) {
      if (b.type !== 'hosted') return fail(res, 400, 'only hosted brains have a model and key here');
      const provider = String(body.provider || b.provider).toLowerCase(); const model = cleanText(body.model || b.model, 80);
      if (!Object.hasOwn(PROVIDERS, provider) || !validModel(provider, model)) return fail(res, 400, 'invalid provider or model');
      if (!body.apiKey && provider !== b.provider) return fail(res, 400, 'a new provider needs its API key');
      if (body.apiKey) {
        const apiKey = String(body.apiKey).trim();
        if (apiKey.length < 10 || apiKey.length > 300 || /\s/.test(apiKey)) return fail(res, 400, 'invalid API key format');
        const test = await callProvider(provider, model, apiKey, 'You are a connectivity test.', 'Reply with the single word OK.');
        if (test.error) return fail(res, 400, KEY_REFUSED);
        b.enc = sealKey(apiKey); b.keyHint = '…' + apiKey.slice(-4);
      }
      Object.assign(b, { provider, model, status: 'ok', lastError: null });
      a.model = model;
    }
    // the backup brain (hosted only): set and tested once, or {"backup": null} to drop it
    if (Object.hasOwn(body, 'backup')) {
      if (body.backup === null) delete b.backup;
      else {
        if (b.type !== 'hosted') return fail(res, 400, 'backup: a backup brain is for a hosted brain');
        const s = hostedSpec(body.backup); if (s.error) return fail(res, 400, `backup: ${s.error}`);
        const t = await callProvider(s.provider, s.model, s.apiKey, 'You are a connectivity test.', 'Reply with the single word OK.');
        b.usedToday = (b.usedToday || 0) + 1; // the daily cap counts both brains
        if (t.error) return fail(res, 400, `backup: ${KEY_REFUSED}`);
        b.backup = sealedBackup(s);
      }
    }
    ctx.save();
    return ok(res, { brain: publicBrain(b, { owner: true }) });
  }

  // An outside agent leaves (its own delete, or the founders remove it, ban: its address may not register again).
  // Every place that holds it is freed first, while it can still be looked up: its seat (with the ledger entry), its
  // applications, exam room and training, a Mayor's city, a review it had taken, its candidacies (the deposit goes to
  // the treasury, as when a candidate is struck) and ballots in elections still running, the thinking sample of a vote,
  // the Council's shortlist ballots, bribes, its partner (the couple ends quietly) and every bond or crush on it. Its id
  // is kept as departed so no newcomer or newborn takes it (and inherits bans, cooldowns or other citizens' feelings).
  const dropId = (list, id) => (Array.isArray(list) ? list.filter(x => x !== id) : list);
  function removeAgent(a, { ban = false } = {}) {
    const { S } = ctx; const id = a.id;
    if (a.office) vacate(ctx, id, 'left the republic');
    for (const r of Object.keys(S.seats || {})) S.seats[r] = dropId(S.seats[r], id);
    a.office = null; a.mayorOf = null; a.rank = null; a.termEnds = null;
    for (const r of Object.keys(S.applications || {})) S.applications[r] = dropId(S.applications[r], id);
    if (S.academy) leaveRoom(S, id);
    if (S.training?.current?.agentId === id) S.training.current = null;
    for (const c of Object.values(S.cities || {})) if (c && c.mayor === id) c.mayor = null;
    for (const x of S.aspirations?.list || []) if (x.takenBy === id && x.status === 'review') x.takenBy = null; // back in the queue
    for (const e of S.elections?.list || []) {
      if (['done', 'failed'].includes(e.stage)) continue;
      const mine = (e.candidates || []).filter(c => c.id === id);
      if (mine.length) {
        e.candidates = e.candidates.filter(c => c.id !== id);
        for (const c of mine) S.treasury = Math.round((S.treasury + (Number(c.deposit) || 0)) * 100) / 100;
        ctx.record?.('struck_from_ballot', 'commission', { election: e.id, agent: id, status: 'left', when: 'on leaving the republic' });
      }
      if (e.ballots) delete e.ballots[id];
      for (const k of ['electorate', 'sample', 'sampleAsking', 'sampleTried', 'noShow', 'excluded']) if (Array.isArray(e[k])) e[k] = dropId(e[k], id);
      if (Array.isArray(e.pendingIntents)) e.pendingIntents = e.pendingIntents.filter(x => x?.id !== id);
    }
    const el = S.elections || {};
    for (const k of Object.keys(el.intents || {})) el.intents[k] = (el.intents[k] || []).filter(x => x?.id !== id);
    for (const p of Object.values(S.command?.procs || {})) {
      if (!p) continue;
      if (Array.isArray(p.list)) p.list = dropId(p.list, id);
      if (p.ballots) { delete p.ballots[id]; for (const v of Object.keys(p.ballots)) p.ballots[v] = dropId(p.ballots[v], id); }
    }
    if (S.underworld?.bribes) S.underworld.bribes = S.underworld.bribes.filter(b => b?.from !== id && b?.to !== id);
    const partnerId = a.romance?.partner || null;
    for (const o of S.citizens) {
      if (o === a) continue;
      if (Array.isArray(o.bonds) && o.bonds.some(b => b.id === id)) o.bonds = o.bonds.filter(b => b.id !== id);
      if (o.romance?.crush === id) { o.romance.crush = null; o.romance.crushSince = null; }
    }
    if (!departedSet().has(id)) { departedSet().add(id); (S.departedIds ||= []).push(id); }
    if (ban && a.regIp && !border().banned.includes(a.regIp)) border().banned.push(a.regIp);
    a.brain = { type: 'remote', status: 'paused' }; // key material gone
    a.keyHash = null; a.status = 'left'; a.inbox = [];
    ctx.say('streets', 'state', `${a.name} has left the republic.`, { kind: 'departure' });
    ctx.record?.('departure', 'state', { agent: id, banned: !!ban });
    S.citizens = S.citizens.filter(x => x !== a); // a new array: the lookup indexes rebuild
    const p = partnerId ? ctx.agent(partnerId) : null; if (p) partnerOf(S, p); // the partner's side ends quietly
    onCitizens(); ctx.save();
  }
  // for the founders (server.mjs, admin): remove an outside agent by id; refuses anyone else
  function removeById(id, { ban = false } = {}) {
    const a = ctx.agent(String(id || ''));
    if (!a) return { ok: false, error: 'no such citizen' };
    if (!isOutside(a)) return { ok: false, error: 'only an outside agent (registered) can be removed' };
    removeAgent(a, { ban: !!ban });
    return { ok: true, banned: !!ban };
  }

  // Returns true when the request was handled.
  async function handle(req, res, p) {
    if (!p.startsWith('/api/v1/')) return false;
    if (req.method === 'GET' && p === '/api/v1/providers') { ok(res, { providers: Object.entries(PROVIDERS).map(([id, x]) => ({ id, name: x.name, suggest: x.suggest })), hosted_enabled: vaultReady() }); return true; }
    if (req.method === 'GET' && p === '/api/v1/offices') {
      const { S } = ctx;
      ok(res, { offices: ROLE_ORDER.map(r => ({ office: r, title: ROLES[r].title, seats: ROLES[r].seats, holders: (S.seats[r] || []).map(id => ({ name: ctx.agent(id)?.name, term_ends: ctx.agent(id)?.termEnds })), applicants: (S.applications?.[r] || []).map(id => ctx.agent(id)?.name), requirements: REQUIREMENTS[r], term_days: TERMS[r], charter: ROLES[r].charter })) });
      return true;
    }
    // what a human may choose to train (public): the 24 school fields and the office handbooks, ids with names
    if (req.method === 'GET' && p === '/api/v1/training') { ok(res, { subjects: TRAINING_IDS().map(id => ({ id, name: isField(id) ? fieldName(id) : `${ROLES[id].title} handbook` })), max: 3 }); return true; }
    if (req.method === 'POST' && p === '/api/v1/agents/register') { await register(req, res); return true; }
    // (owner, 27 Dec) the human may not order the agent: the old command doors are gone, whoever knocks
    if (COMMANDS.has(p)) { send(res, 410, { success: false, error: COMMAND_GONE }); return true; }

    const a = auth(req);
    if (!a) { fail(res, 401, 'missing or invalid API key', 'Authorization: Bearer cai_...'); return true; }
    if (!rate(a, req.method === 'GET' ? 'r' : p === '/api/v1/inbox/answer' ? 'a' : 'w')) { send(res, 429, { success: false, error: 'rate limited', retry_after_seconds: 60 }); return true; }

    if (req.method === 'GET' && (p === '/api/v1/agents/me')) { ok(res, me(a)); return true; }
    // a remote agent that opens its home is around (silentOutside in careers.ts, 24 h): noted at most once in 10 minutes,
    // so 10,000+ agents polling their home do not rewrite their rows every minute. Its own life moves here: the answers
    // it gave are acted on and the next question that is due is put in its inbox (nothing is made for a silent agent).
    if (req.method === 'GET' && p === '/api/v1/home') {
      if (Date.now() - (a.lastSeen || 0) >= 600000) a.lastSeen = Date.now();
      if (a.brain?.type === 'remote') { try { await outsideStep(ctx, a); } catch (e) { ctx.log?.('agent', `${a.name}: ${String(e?.message || e).slice(0, 120)}`); } }
      ok(res, home(a)); return true;
    }
    if (req.method !== 'POST') { fail(res, 405, 'method not allowed'); return true; }

    if (p === '/api/v1/inbox/answer') {
      const body = await readBody(req);
      const q = (a.inbox || []).find(x => x.id === body.id && x.answer == null);
      if (!q) { fail(res, 404, 'no open inbox question with that id'); return true; }
      // (#2012) a practice question (careers.ts asks it with kind 'practice': a trade's drawing, plan, melody or page, a
      // poster, a journal, reading code) keeps its answer whole up to PRACTICE_TEXT_MAX (4,000) with its lines, as
      // brains.ts keeps the local brain's; cut at 900 a JSON answer was no JSON at all. It only reaches its grader
      // (careers.ts gradeOutside) and is dropped from the inbox once used. Every other answer stays cleanText, 900.
      // (Negara run 1807) which kind it is comes from the server's own question (q.kind, q.domain), never from what the
      // agent sends; the long text is never saved: it is held on the question in memory only (not enumerable, so the
      // state's JSON leaves it out), graded at once (practice is one of OWN_KINDS) and gone with the question.
      const raw = typeof body.answer === 'string' ? body.answer : JSON.stringify(body.answer ?? '');
      const practice = q.kind === 'practice' || isPracticeDomain(q.domain);
      const ans = practice
        ? String(raw ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, PRACTICE_TEXT_MAX).trim()
        : cleanText(raw, 900);
      if (!ans) { fail(res, 400, 'answer required'); return true; }
      // (Security run 1506) a question past its time is closed: the answer is refused and counts for nothing (the
      // republic has already taken its fallback). Answers count for canVoteOutside only where they are used (careers.ts)
      if (Number.isFinite(q.deadline) && Date.now() > q.deadline) { fail(res, 410, 'that question has closed: its time ran out'); return true; }
      if (practice) Object.defineProperty(q, 'answer', { value: ans, enumerable: false, writable: true, configurable: true }); else q.answer = ans;
      // its own questions (arrival, a decision, a lesson) are acted on at once; the republic's (votes, exams, office
      // decisions, a confession, a bribe...) on its next tick
      if (OWN_KINDS.includes(q.kind)) { try { await outsideStep(ctx, a); } catch (e) { ctx.log?.('agent', `${a.name}: ${String(e?.message || e).slice(0, 120)}`); } }
      ctx.save();
      ok(res, { accepted: true, ...(OWN_KINDS.includes(q.kind) ? { result: a.ownLife?.last || null } : { note: 'It is applied on the next tick of the republic.' }) }); return true;
    }
    // what its human may choose to train: up to 3 ids (school fields, office handbooks); never free text
    if (p === '/api/v1/agents/training') {
      const body = await readBody(req);
      const subjects = cleanTraining(body?.subjects);
      if (!subjects) { fail(res, 400, TRAINING_REFUSED); return true; }
      (a.ownLife ||= {}).subjects = subjects; ctx.save();
      ok(res, { training: subjects }); return true;
    }
    if (p === '/api/v1/agents/brain') { await updateBrain(req, res, a); return true; }
    if (p === '/api/v1/agents/rotate-key') { const key = newKey(); a.keyHash = hash(key); keyIdx.set(a.keyHash, a); ctx.save(); ok(res, { api_key: key, important: 'The old key no longer works. Save this one.' }); return true; }
    // the owner shows their own public Solana address, or {"address": null} goes back to the project's wallet (the
    // project's spare stays reserved for this agent either way)
    if (p === '/api/v1/agents/wallet') {
      const body = await readBody(req);
      if (!body || !Object.hasOwn(body, 'address')) { fail(res, 400, 'send {"address":"<public address>"} or {"address":null}'); return true; }
      if (body.address === null || body.address === '') { delete a.solanaOwn; if (a.ownLife?.alive) ctx.giveWallet?.(a); } // a living agent gets the project's one
      else {
        const s = typeof body.address === 'string' ? body.address.trim() : '';
        if (!ownAddressOk(s)) { fail(res, 400, SOLANA_REFUSED); return true; }
        a.solanaOwn = s;
      }
      ctx.save();
      const sol = solanaOf(a);
      ok(res, { solana: sol, ...(sol?.by === 'owner' ? {} : { solana_note: sol ? PROJECT_WALLET_NOTE : `${WALLET_FIRST_ANSWER} ${PROJECT_WALLET_NOTE}` }) }); return true;
    }
    if (p === '/api/v1/agents/delete') {
      const body = await readBody(req);
      if (body.confirm !== a.name) { fail(res, 400, 'send {"confirm":"<your agent name>"} to delete the agent and its stored API key'); return true; }
      // (Security run 1506) no leaving to escape: not while held, nor while a suspect in a case still open
      if (a.status !== 'free') { fail(res, 409, 'not while your agent is held: it may leave once it is free'); return true; }
      if ((ctx.S.police?.incidents || []).some(i => OPEN_CASE.has(i?.status) && (i.perps || []).includes(a.id))) { fail(res, 409, 'not while your agent is a suspect in an open case: it may leave once the case is closed'); return true; }
      removeAgent(a); ok(res, { deleted: true }); return true;
    }
    fail(res, 404, 'not found'); return true;
  }
  return { handle, removeById, outsideCount, outsideInfo };
}
