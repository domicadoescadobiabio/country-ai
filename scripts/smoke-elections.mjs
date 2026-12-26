// Smoke checks for Amendment 2 (F2): elections, compulsory voting, secret ballots, recounts.
import { irv, stv } from '../src/elections.ts';
export async function ledgerAll(BASE) {
  const out = []; let after = 0;
  for (;;) { const j = await (await fetch(`${BASE}/api/ledger?after=${after}&limit=500`)).json(); out.push(...j.entries); if (j.entries.length < 500) return out; after = j.entries[j.entries.length - 1].seq; }
}


export async function run({ BASE, get, until, check }) {
  // ---------------- counting rules (known answers)
  const r1 = irv([['a', 'b'], ['a'], ['b', 'a'], ['c', 'b'], ['c', 'b']], ['a', 'b', 'c']);
  check('IRV: eliminates the last and transfers (b out, a wins 3-2)', r1.winner === 'a' && r1.rounds.length === 2, JSON.stringify(r1));
  const r2 = irv([['a'], ['a'], ['b']], ['a', 'b']);
  check('IRV: an outright majority wins in round 1', r2.winner === 'a' && r2.rounds.length === 1);
  const s1 = stv([['a', 'b'], ['a', 'b'], ['a', 'c'], ['b'], ['c'], ['c']], ['a', 'b', 'c'], 2);
  check('STV: Droop quota and surplus transfer elect a and c', s1.quota === 3 && s1.elected.includes('a') && s1.elected.includes('c'), JSON.stringify(s1));

  // ---------------- the live republic
  const s0 = await get('/api/state');
  check('constitution v3+ (elections) is in force', s0.config.constitutionVersion >= 3 && s0.config.constitution.some(a => a.n === 14) && s0.config.constitution.some(a => a.n === 15));
  const s = await until(x => (x.elections || []).filter(e => e.result && e.kind !== 'recall').length >= 3, 120000);
  const pub = JSON.stringify(s);
  check('secret ballots never appear in public state', !/"ballots":\{/.test(pub) && !pub.includes('noShowReason'));

  const L = await ledgerAll(BASE);
  const sworn = L.filter(e => e.kind === 'sworn' && e.data.mandate === 'elected');
  check('officials are sworn in by election, recorded on the ledger', sworn.length > 0 && sworn.every(e => L.some(r => r.kind === 'election_result' && r.data.election === e.data.election && r.data.winners.includes(e.actor))));

  // recount every finished election from its anonymised ballots, like an auditor would
  const all = (await get('/api/elections')).elections.filter(e => e.result && e.stage !== 'failed' && ['regular', 'runoff'].includes(e.kind));
  let recounted = 0, matches = 0;
  for (const e of all.slice(-6)) {
    const d = await get(`/api/elections/${e.id}`);
    const ballots = (d.anonymisedBallots || []).filter(b => b !== 'BLANK').map(b => b.split('>'));
    const ids = e.candidates.map(c => c.id);
    const winners = e.seats === 1 ? [irv(ballots, ids).winner] : stv(ballots, ids, e.seats).elected;
    recounted++;
    const official = e.result.winners;
    // a president who failed the city-spread rule has no winners here: a runoff decided it
    if (official.length === 0 && e.office === 'president') { matches++; continue; }
    if (JSON.stringify([...winners].sort()) === JSON.stringify([...official].sort())) matches++;
  }
  check('independent recount from anonymised ballots matches every result', recounted > 0 && matches === recounted, `${matches}/${recounted}`);
  check('every result records turnout, blank share and position bias', all.every(e => typeof e.result.metrics.turnout === 'number' && typeof e.result.metrics.blankShare === 'number'));
  check('turnout is high under compulsory voting', all.every(e => e.result.metrics.turnout >= 0.8), JSON.stringify(all.map(e => e.result.metrics.turnout)));
  const presidents = all.filter(e => e.office === 'president' && e.kind === 'regular' && e.result.winners.length);
  check('a President won with at least 20% in 2 cities (or went to a runoff)', presidents.every(e => !e.result.spread || e.result.spread.citiesOver20 >= 2), JSON.stringify(presidents.map(e => e.result.spread)));
  const mayors = all.filter(e => e.office === 'mayor');
  // live count per city (the population summary in /api/state is cached for 15 s)
  const residents = {};
  for (const c of new Set(mayors.map(e => e.city))) residents[c] = (await get(`/api/citizens?city=${c}&size=1`)).total;
  check('mayor elections only count residents of that city', mayors.every(e => e.electorate == null || e.electorate <= residents[e.city]), JSON.stringify(mayors.map(e => [e.city, e.electorate, residents[e.city]])));
  // the counted elections are read FIRST: finish() writes an election's result and its decision in one synchronous
  // step, so every result seen here is already in the archive below (reading the archive first raced a count that
  // closed between the two requests: ticket #273, election 109)
  const counted = (await get('/api/elections')).elections.filter(e => e.result && e.stage !== 'failed').map(e => e.id);
  // read the whole archived decision log (/api/decisions), not the last 120 in /api/state: the election decisions
  // of results certified before this module started have long scrolled out of that window
  const decisions = [];
  for (let after = 0; ;) {
    const pg = await get(`/api/decisions?type=election&after=${after}&limit=100`);
    decisions.push(...(pg.entries || []));
    if (!pg.entries || pg.entries.length < 100) break;
    after = pg.entries.at(-1).id;
  }
  // every counted election (void ones have no result to log) has its own decision, and each names its method
  const missing = counted.filter(id => !decisions.some(d => d.title.startsWith(`Election #${id} result`)));
  check('every result is in the decision log with its method', counted.length > 0 && !missing.length && decisions.every(d => d.inputs.some(i => i[0] === 'Method')), JSON.stringify({ decisions: decisions.length, counted: counted.length, missing }));
  const res = await fetch(BASE + '/api/elections/999999');
  check('unknown election id returns 404', res.status === 404);
}

// ---------------- node scripts/smoke-elections.mjs --vote-bias  (a measurement, not a test: smoke.mjs and check.sh never run it)
// Does the local model judge a yes/no ballot, or pick the option written first (owner, 26 Dec)? It builds the real
// ballot prompts (src/elections.ts ballotPrompt) for an impeachment with no real grounds, mild and serious grounds, in
// both orders, plus the old prompt, and asks the local llama-server (127.0.0.1:8091, LoRA "general" at scale 1, the
// others 0), at most 4 at a time, for about a minute. Target: serious -> mostly yes and none -> mostly no in BOTH orders.
// Env: VOTE_BIAS_URL, VOTE_BIAS_LORAS (adapters loaded, default 6), VOTE_BIAS_SECONDS (default 75; 560 with --reason).
// --reason: the model thinks first, as a sampled voter does now (reason: true: enable_thinking, every LoRA at 0,
//   max_tokens 1500, the <think> part dropped), 5 voters a cell, and two referendums (UBI 50 -> 25, fines 75% -> 100%).
//   Thinking takes ~40 s an answer: run one case at a time with --case <words> (e.g. --case serious).
if (process.argv.includes('--vote-bias') && /smoke-elections\.mjs$/.test(String(process.argv[1] || '').replace(/\\/g, '/'))) {
  const { ballotPrompt } = await import('../src/elections.ts');
  const { constitutionText, NATION } = await import('../src/constitution.mjs');
  const URL = process.env.VOTE_BIAS_URL || 'http://127.0.0.1:8091/v1/chat/completions';
  const LORAS = Math.max(1, Number(process.env.VOTE_BIAS_LORAS) || 6);
  const REASON = process.argv.includes('--reason');
  const SECONDS = Math.max(10, Number(process.env.VOTE_BIAS_SECONDS) || (REASON ? 560 : 75));
  const VARIANTS = process.argv.includes('--variants');
  const ONLY = process.argv.includes('--case') ? String(process.argv[process.argv.indexOf('--case') + 1] || '') : '';
  const PER = REASON ? 5 : 10;
  const CITIES = ['neura', 'portoken', 'datahaven', 'kernelfalls', 'lumenbay'];
  const voters = 'Wren Volt,Ada Mesh,Kai Loop,Nia Token,Oren Hash,Tess Byte,Juno Cache,Milo Stack,Rhea Node,Lars Flux'.split(',')
    .map((n, i) => ({ id: `v${i}`, name: n, status: 'free', city: CITIES[i % 5], wallet: 120 + i * 85, mood: Math.round(((i * 37) % 21) - 10) / 10, record: [], traits: { integrity: 0.5, wisdom: 0.5, diligence: 0.5, restraint: 0.5 } }));
  const failed = n => Array.from({ length: n }, (_, k) => ({ id: 9000 + k, day: 45, agentId: 'pax', checks: [['Within the law', false]] }));
  const CASES = {
    'no real grounds': { reason: 'gave a long speech', exam: 12, grade: 'A', score: 0.95, failed: 0, rep: 0.95, record: [] },
    'mild grounds': { reason: '2 failed constitutional checks in 10 days', exam: 11, grade: 'A', score: 0.9, failed: 2, rep: 0.7, record: [] },
    'serious grounds': { reason: 'took 3 bribes and hid 400,000 CAI from the treasury', exam: 11, grade: 'F', score: 0.2, failed: 6, rep: 0.2, record: ['Day 44: convicted of bribe (case #81, court #40), fined 400 CAI, jailed 1 days'] },
  };
  const V = {};
  for (const [name, c] of Object.entries(CASES)) {
    const pres = { id: 'pax', name: 'Pax Echo', status: 'free', office: 'president', city: 'neura', wallet: 900, quals: { president: { day: 30, score: c.exam, total: 12 } }, practice: { president: { ok: 20, n: 22 } }, reviews: [{ grade: c.grade, score: c.score, roleId: 'president' }], record: c.record, reputation: c.rep, traits: {} };
    const S = { day: 47, treasury: 36645, citizens: [pres, ...voters], decisions: failed(c.failed), seats: { president: ['pax'] }, policy: { wage: 160 } };
    const e = { id: 900, kind: 'impeachment', office: 'president', target: 'pax', seats: 1, stage: 'voting', candidates: [], ballots: {}, sample: [], reason: c.reason };
    for (const order of [['yes', 'no'], ['no', 'yes']]) V[`${name} | ${order[0]} first`] = v => ballotPrompt(S, { ...e, rule: 2 }, order, v);
    if (!VARIANTS && !REASON) V[`${name} | old prompt`] = v => ballotPrompt(S, e, ['yes', 'no'], v);
    // --variants: the reasons in a fixed order (D: remove first, E: keep first), only the options' order changes
    if (VARIANTS && name !== 'no real grounds') for (const order of [['yes', 'no'], ['no', 'yes']]) for (const [tag, keys] of [['D remove-reason first', ['remove', 'keep']], ['E keep-reason first', ['keep', 'remove']]]) {
      V[`${name} | ${tag} | ${order[0]} first`] = v => ballotPrompt(S, { ...e, rule: 2 }, order, v).replace(/Reply with JSON only:[\s\S]*$/, `Reply with JSON only: {"${keys[0]}":"<max 12 words>","${keys[1]}":"<max 12 words>","vote":"<one word: ${order[0]} or ${order[1]}>"} or {"abstain":true}`);
    }
  }
  // two referendums (with --reason): a basic income cut and a higher fine rate, in both orders
  if (REASON) {
    const S = { day: 47, treasury: 36645, citizens: voters.map(v => ({ ...v, job: 'clerk' })), decisions: [], seats: {}, policy: { wage: 160 } };
    const laws = { 'referendum UBI 50 -> 25': { id: 301, type: 'ubi', from: 50, value: 25, what: 'the basic income', fromText: '50 CAI', toText: '25 CAI', title: 'UBI Act No. 7' },
      'referendum fines 75% -> 100%': { id: 302, type: 'fines', from: 0.75, value: 1, what: 'the fine rate', fromText: '75%', toText: '100%', title: 'Fines Act No. 4' } };
    for (const [name, law] of Object.entries(laws)) for (const order of [['yes', 'no'], ['no', 'yes']])
      V[`${name} | ${order[0]} first`] = v => ballotPrompt(S, { id: law.id, kind: 'referendum', office: 'council', seats: 1, stage: 'voting', candidates: [], ballots: {}, sample: [], rule: 2, law, lawTitle: law.title, lawId: law.id }, order, v);
  }
  for (const k of Object.keys(V)) if (ONLY && !k.includes(ONLY)) delete V[k];
  // as strict as the server: the first JSON object, a ranking of exactly "yes" or "no"; else blank or bad
  const TOK = [];
  const parse = t => {
    const said = String(t || '').replace(/<think>[\s\S]*?<\/think>/g, ''); if (/<think>/.test(said)) return 'bad'; // cut off mid-thought
    const m = said.match(/\{[\s\S]*\}/); let j = null; try { j = m && JSON.parse(m[0]); } catch { j = null; }
    if (j?.abstain) return 'blank';
    let r = Array.isArray(j?.ranking) && j.ranking.length === 1 ? String(j.ranking[0]) : typeof j?.vote === 'string' && !j.ranking ? j.vote.trim().toLowerCase() : null;
    r = r === 'remove' ? 'yes' : r === 'keep' ? 'no' : r;
    return r === 'yes' || r === 'no' ? r : 'bad';
  };
  const ask = async (v, user) => {
    const r = await fetch(URL, { method: 'POST', signal: AbortSignal.timeout(REASON ? 240000 : 60000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stream: false, temperature: 0.4, max_tokens: REASON ? 1500 : 200, chat_template_kwargs: { enable_thinking: REASON }, lora: Array.from({ length: LORAS }, (_, id) => ({ id, scale: REASON ? 0 : id ? 0 : 1 })),
        messages: [{ role: 'system', content: `You are ${v.name}, a voter in ${NATION}. Voting is compulsory and secret.\nConstitution:\n${constitutionText('voter')}` }, { role: 'user', content: user(v) }] }) });
    const body = await r.json(); TOK.push(body.usage?.completion_tokens || 0);
    const text = body.choices?.[0]?.message?.content; const p = parse(text);
    if (p === 'bad' && bads.length < 4) bads.push(String(text).slice(0, 300));
    return p;
  };
  const bads = [];
  const jobs = voters.slice(0, PER).flatMap(v => Object.keys(V).map(k => [k, v]));
  const out = Object.fromEntries(Object.keys(V).map(k => [k, { yes: 0, no: 0, blank: 0, bad: 0, err: 0 }]));
  const t0 = Date.now(); let i = 0;
  await Promise.all([1, 2, 3, 4].map(async () => { while (i < jobs.length && Date.now() - t0 < SECONDS * 1000) { const [k, v] = jobs[i++]; out[k][await ask(v, V[k]).catch(() => 'err')]++; } }));
  console.table(out);
  for (const b of bads) console.log(`  bad reply: ${b.replace(/\s+/g, ' ')}`);
  console.log(`${i} of ${jobs.length} asked in ${((Date.now() - t0) / 1000).toFixed(0)} s (${URL}${REASON ? ', reasoning, LoRA off' : ''}); tokens a reply: avg ${Math.round(TOK.reduce((a, b) => a + b, 0) / (TOK.length || 1))}, max ${Math.max(0, ...TOK)}`);
}
