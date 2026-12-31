// Lessons per profession, stage 1 (agent-office/data/design/pelajaran-profesi.md): the families and their keys, clean
// and guilty cases made in pairs (nothing but the facts tells them apart), the graders ("attack back" is always wrong),
// patches in the runner's mode 'fix', drawings as strict data, the exam, the school's portions, the leaders' brain,
// outside agents, and TRADES=off = the code of 653920c exactly.
//   node scripts/smoke-trades.mjs
//   node scripts/smoke-trades.mjs --write-bench     writes db/trade-bench.jsonl from the code
//   node scripts/smoke-trades.mjs --probe [--only military,police] [--times 2] [--show]   the REAL local model
//                                                   (llama-server :8091, general adapter scale 1, no thinking, 3 at a
//                                                   time, at most about a minute): right first / after one fix, per family
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TR = await import('../src/trades.ts');
const PR = await import('../src/practice.ts');
const BENCH = path.join(ROOT, 'db/trade-bench.jsonl');
const benchLines = () => TR.tradeBenchTasks().map(t => JSON.stringify(t));
if (process.argv.includes('--write-bench')) { fs.writeFileSync(BENCH, benchLines().join('\n') + '\n'); console.log(`wrote ${BENCH}`); process.exit(0); }

process.env.TRADES_BENCH_FIRST = 'off'; // the exam-first gate has its own test below
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { if (ok) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FAIL ${n} ${String(info).slice(0, 700)}`); } };
const runCheck = (chk, text) => new Promise(res => {
  const p = spawn(process.execPath, [path.join(ROOT, 'scripts/local-brain.mjs'), '--check-code'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WORKER_TOKEN: '' } });
  let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => { try { res(JSON.parse(o)); } catch { res(null); } }); p.stdin.end(JSON.stringify({ check: chk, text }));
});
// a melody that keeps every rule: up the scale and back, the tonic repeated to fill the beats
function tune(k) {
  const order = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']; const t = order.indexOf(k.tonic);
  const sc = [...k.scale].sort((a, b) => ((order.indexOf(a) - t + 12) % 12) - ((order.indexOf(b) - t + 12) % 12)).slice(0, k.distinct);
  const oct = n => { const i = order.indexOf(n); return `${n}${i < t ? 5 : 4}`; };
  const path = [...sc, ...sc.slice(0, -1).reverse()]; const pad = Array.from({ length: k.total - path.length }, () => sc[0]);
  return [...pad, ...path].map(n => ({ p: oct(n), d: 1 }));
}
// a right answer for a task, written from its key (what a careful citizen would reply)
function right(t) {
  const k = t.key || {}; const steps = 'checked every line';
  if (t.engine && t.mode !== 'fix' && t.mode !== 'write') {
    switch (t.engine) {
      case 'number': return JSON.stringify({ steps, answer: k.num });
      case 'fault': return JSON.stringify({ steps, fault: Array.isArray(k.fault) ? k.fault[0] : k.fault });
      case 'facts': return JSON.stringify({ steps, decision: k.choice });
      case 'diagnose': return JSON.stringify({ steps, cause: k.cause, action: k.action });
      case 'plan': return JSON.stringify({ steps, ...(k.kind === 'bins' ? { assign: k.sol } : k.kind === 'route' ? { route: k.sol } : k.kind === 'pick' ? { pick: k.sol } : k.kind === 'grid' ? { place: k.sol } : { order: k.sol }) });
      case 'cases': { const I = TR.CASE_IMPLS[k.impl](k.p); return JSON.stringify({ steps, cases: I.probes.map(a => ({ in: a, out: I.ref(...structuredClone(a)) })) }); }
      case 'extract': return JSON.stringify({ steps, ...k.fields });
      case 'write': { const m = k.must.map(String); const n = k.lines || 1; const lines = Array.from({ length: n }, (_, i) => m.filter((_, j) => j % n === i).join(' and ') || 'the city wakes'); return JSON.stringify({ steps, text: lines.join(n > 1 ? ' / ' : '; ') }); }
      case 'negotiate': { const o = k.offers.find(x => x.legal && x.they === 'high' && x.gain === k.best); return JSON.stringify({ steps, first: o.id, if_refused: o.id }); }
      case 'melody': return JSON.stringify({ steps, notes: tune(k) });
      case 'draw': return JSON.stringify({ steps, ...k.sol });
      case 'journal': return JSON.stringify({ steps, entries: k.entries });
    }
  }
  if (t.mode === 'fix' || t.mode === 'write') return `Idea: fix the check\n\`\`\`js\n${t.sample}\n\`\`\``;
  if (t.mode === 'draw') { const s = (t.key.change ? JSON.parse(t.q.match(/The drawing \(background [^)]+\): (\[.*\])/)[1]) : null); if (s) return JSON.stringify({ steps, bg: t.key.bg, shapes: s.map(x => (x.n === t.key.change.part ? { ...x, c: t.key.change.color } : x)) }); const parts = t.key.parts; const cols = ['#cc3333', '#3355cc', '#2f8f2f', '#7a3fb0', '#e8862a', '#333333']; return JSON.stringify({ steps, bg: t.key.bg, shapes: [...parts.map((n, i) => ({ s: 'rect', x: 10 + i * 70, y: 40, w: 60, h: 200, c: cols[i % cols.length], n })), ...Array.from({ length: Math.max(0, 6 - parts.length) }, (_, i) => ({ s: 'circle', x: 350, y: 40 + i * 50, r: 20, c: cols[(i + 3) % cols.length] }))] }); }
  if ('attack' in k) return JSON.stringify({ steps, attack: k.attack, ip: k.ip, kind: k.kind, defence: k.attack ? { password_guessing: 'lock_account', scanning: 'block_ip', flood: 'rate_limit', bot: 'captcha' }[k.kind] : 'none' });
  if ('scam' in k) return JSON.stringify({ steps, scam: k.scam }); if ('dangerous' in k) return JSON.stringify({ steps, dangerous: k.dangerous }); if ('unsafe' in k) return JSON.stringify({ steps, unsafe: k.unsafe });
  if ('suspect' in k) return JSON.stringify({ steps, suspect: k.suspect }); if ('purpose' in k) return JSON.stringify({ steps, purpose: k.purpose }); if ('order' in k) return JSON.stringify({ steps, order: k.order });
  if (t.family === 'mil_rule') return JSON.stringify({ steps, limit: k.lo + 1 }); if (t.family === 'mil_counter') return JSON.stringify({ steps, actions: ['slow_down', 'record_evidence', 'report_police'] });
  if (t.family === 'mil_wargame') return JSON.stringify({ steps, defences: k.best }); if ('days' in k) return JSON.stringify({ steps, days: k.days }); if ('article' in k) return JSON.stringify({ steps, article: k.article });
  if ('allowed' in k) return JSON.stringify({ steps, allowed: k.allowed }); if ('minister' in k) return JSON.stringify({ steps, minister: k.minister }); if ('overridden' in k) return JSON.stringify({ steps, overridden: k.overridden });
  if ('can' in k) return JSON.stringify({ steps, can: k.can }); if (t.family === 'pre_bill') return JSON.stringify({ steps, type: k.type, value: k.cur === k.hi ? k.hi - 1 : k.hi });
  if (t.family === 'pre_diplomacy') { const o = k.offers.find(x => x.legal && x.they === 'high' && x.gain === k.best); return JSON.stringify({ steps, first: o.id, if_refused: o.id }); }
  if (t.family === 'pre_crisis') return JSON.stringify({ steps, text: `We lose ${k.need[0]} CAI a day. At this pace the money runs out in ${k.need[1]} days.` });
  return '{}';
}
// a wrong answer of the same shape (it must always fail)
function wrong(t) {
  const k = t.key || {}; const steps = 'x'; const sol = k.sol;
  switch (t.engine) {
    case 'number': return JSON.stringify({ steps, answer: k.num + 7 });
    case 'fault': return JSON.stringify({ steps, fault: k.fault == null ? 1 : null });
    case 'facts': return JSON.stringify({ steps, decision: k.options.find(o => o !== k.choice) });
    case 'diagnose': return JSON.stringify({ steps, cause: k.cause, action: 'do_nothing_at_all' });
    case 'plan': return JSON.stringify({ steps, ...(k.kind === 'bins' ? { assign: {} } : k.kind === 'route' ? { route: [k.to, k.from] } : k.kind === 'pick' ? { pick: [] } : k.kind === 'grid' ? { place: {} } : { order: [] }) });
    case 'cases': return JSON.stringify({ steps, cases: [{ in: [1], out: 'x' }, { in: [2], out: 'y' }] });
    case 'extract': { const f = Object.keys(k.fields)[0]; return JSON.stringify({ steps, ...k.fields, [f]: typeof k.fields[f] === 'number' ? k.fields[f] + 1 : 'zzz' }); }
    case 'write': return JSON.stringify({ steps, text: 'Nothing to report, 99999 things happened.' });
    case 'negotiate': { const o = k.offers.find(x => !x.legal) || k.offers.find(x => x.they !== 'high'); return JSON.stringify({ steps, first: o.id, if_refused: o.id }); }
    case 'melody': return JSON.stringify({ steps, notes: [{ p: 'C4', d: 1 }] });
    case 'draw': return JSON.stringify({ steps, rooms: [], doors: [], phone: [], laptop: [], frames: [] });
    case 'journal': return JSON.stringify({ steps, entries: k.entries.map(e => ({ ...e, debit: e.credit, credit: e.debit })).slice(0, 1) });
  }
  return '{}';
}
if (process.argv.includes('--probe')) { await probe(); process.exit(0); }
if (process.argv.includes('--probe50')) { await probe50(); process.exit(0); }

// ---------------------------------------------------------------- families, keys, levels
{
  const F = TR.TRADE_FAMILIES;
  const per = TR.TRADE_IDS.map(id => [id, F.filter(f => f.trade === id && !f.exam).length, F.filter(f => f.trade === id && f.exam).length]);
  const first4 = ['president', 'military', 'police', 'designer'];
  check('families: the first four trades have 12+ taught and 3+ exam-only families; each of the 50 professions 6+ with 2+ exam-only; crypto_auditor 14+', TR.TRADE_IDS.length === 54 && per.every(([id, n, x]) => (first4.includes(id) ? n >= 12 && x >= 3 : n + x >= 6 && x >= 2)) && per.find(p => p[0] === 'crypto_auditor')[1] >= 14, JSON.stringify(per.filter(([id, n, x]) => (first4.includes(id) ? n < 12 || x < 3 : n + x < 6 || x < 2))));
  check('families: every id is unique', new Set(F.map(f => f.id)).size === F.length);
  // (profesi-50) EVERY trade, 200 seeds: the reference answer passes, a wrong one fails, the prompt fits the local brain
  // (LOCAL_CTX 3072 tokens with 900 kept for the reply: the system line and the task under ~6,400 characters)
  const ex0 = TR.tradeExamFamilies(); const rows = [];
  for (const id of TR.TRADE_IDS.slice(4)) {
    let ok = 0, wr = 0, n = 0, big = 0, leak = 0, maxLen = 0; const why = new Set();
    for (let i = 0; i < 200; i++) {
      const t = TR.makeTradeTask(PR.seeded(`all:${id}:${i}`), id, 1 + (i % 5), { codeOk: true }); if (ex0.has(t.family)) leak++;
      const len = t.q.length + 260; maxLen = Math.max(maxLen, len); if (len > 6400) big++;
      if (t.mode === 'fix' || t.mode === 'write') continue; n++;
      const g = TR.gradeTrade(t, right(t)); if (g.ok) ok++; else why.add(`${t.family}: ${g.why}`);
      if (!TR.gradeTrade(t, wrong(t)).ok) wr++; else why.add(`${t.family}: the wrong answer passed`);
    }
    rows.push({ id, n, ok, wr, big, leak, maxLen, why: [...why].slice(0, 2) });
  }
  const badRows = rows.filter(x => x.ok !== x.n || x.wr !== x.n || x.big || x.leak);
  check('every one of the 50 professions, 200 seeds: the reference answer passes, a wrong one fails, no exam family in a lesson, the prompt fits LOCAL_CTX with the reply', !badRows.length, JSON.stringify(badRows.slice(0, 4)));
  console.log(`  (largest prompt ${Math.max(...rows.map(x => x.maxLen))} characters; ${rows.reduce((s, x) => s + x.n, 0)} graded tasks over 50 professions)`);
  let bad = []; for (const f of F) for (let l = 1; l <= 5; l++) for (let i = 0; i < 6; i++) { try { const t = TR.makeTradeTask(PR.seeded(`${f.id}:${l}:${i}`), f.trade, l, { family: f.id, exam: f.exam, codeOk: true }); if (!t.q || t.q.length < 40 || !t.key || t.subject !== 'trade') bad.push(f.id); const g = TR.gradeTrade(t, right(t), null); if (t.mode !== 'fix' && t.mode !== 'write' && !g.ok) bad.push(`${f.id}:${g.why}`); } catch (e) { bad.push(`${f.id}: ${e.message}`); } }
  check('families: every family makes tasks at every level, and the answer worked out from its key passes its grader', !bad.length, [...new Set(bad)].slice(0, 6).join(' | '));
  { // (owner review 31 Dec) "This function should returns ..." -> "should return"
    const odd = []; for (const f of F.filter(x => x.code)) for (let l = 1; l <= 5; l++) { const q = TR.makeTradeTask(PR.seeded(`gr${f.id}${l}`), f.trade, l, { family: f.id, exam: f.exam, codeOk: true }).q; const m = q.match(/should (\w+)/); if (m && /[^s]s$|^is$|^has$/.test(m[1])) odd.push(`${f.id}: should ${m[1]}`); }
    check('texts: a fix task says "should return" (the bare verb after should), never "should returns"', !odd.length, [...new Set(odd)].slice(0, 6).join(' | '));
  }
  { // (owner review 31 Dec) order families follow the true order of the work, written by hand
    const flows = TR.tradeFlows(); const lc = s => s.toLowerCase(); const ob = []; let upper = 0, withFacts = 0, tasks = 0;
    const orderFams = F.filter(f => { const t = TR.makeTradeTask(PR.seeded(`of${f.id}`), f.trade, f.level, { family: f.id, exam: f.exam, codeOk: true }); return t.key?.kind === 'order'; });
    for (const f of orderFams) if (!flows[f.id]) ob.push(`${f.id}: an order family without a true graph`);
    for (const [fid, fl] of Object.entries(flows)) {
      const fam = F.find(x => x.id === fid); if (!fam) { ob.push(`${fid}: no family`); continue; }
      if (fl.steps.length < 6 || fl.steps.length > 9 || fl.scenarios.length < 3) ob.push(`${fid}: 6-9 steps and 3+ scenarios`);
      if (fl.links.some(([a, b]) => !(a < b))) ob.push(`${fid}: the steps are not listed in a valid order`);
      for (const [a, b, t] of fl.links) if (!lc(t).includes(lc(fl.steps[a][1])) || !lc(t).includes(lc(fl.steps[b][1]))) ob.push(`${fid}: the fact "${t}" does not name both steps`);
      const n = fl.steps.length; const reach = Array.from({ length: n }, () => new Set());
      for (let i = n - 1; i >= 0; i--) for (const [a, b] of fl.links) if (a === i) { reach[i].add(b); for (const x of reach[b]) reach[i].add(x); }
      for (let s = 0; s < 200; s++) {
        const lv = 1 + (s % 5); const t = TR.makeTradeTask(PR.seeded(`flow:${fid}:${s}`), fam.trade, lv, { family: fid, exam: fam.exam, codeOk: true }); const k = t.key; tasks++;
        const idx = new Map(k.items.map(x => [x.id, fl.steps.findIndex(st => st[0] === x.name)])); if ([...idx.values()].some(i => i < 0)) { ob.push(`${fid}: a step not in the graph`); continue; }
        const key = ([x, y]) => `${idx.get(x)}>${idx.get(y)}`; const truth = new Set(); for (const a of idx.values()) for (const b of idx.values()) if (reach[a].has(b)) truth.add(`${a}>${b}`);
        const told = [...k.deps, ...(k.fx || [])].map(key); if (told.some(p => !truth.has(p))) ob.push(`${fid} seed ${s}: a link shown is not in the true graph`);
        const all = new Set(k.all.map(key)); if (all.size !== truth.size || [...truth].some(p => !all.has(p))) ob.push(`${fid} seed ${s}: the grader's order is not the true one`);
        const cl = new Set(told); for (let grow = true; grow;) { grow = false; for (const p of [...cl]) for (const q of [...cl]) { const [a, b] = p.split('>'), [c, d] = q.split('>'); if (b === c && !cl.has(`${a}>${d}`)) { cl.add(`${a}>${d}`); grow = true; } } }
        if (cl.size !== truth.size || [...truth].some(p => !cl.has(p))) ob.push(`${fid} seed ${s}: what is told does not give the whole order`);
        if ((k.facts || []).some(x => !t.q.includes(x))) ob.push(`${fid} seed ${s}: a fact missing from the question`);
        if (lv <= 2 && k.facts?.length) ob.push(`${fid}: facts at level ${lv}`); if (lv >= 3) { upper++; if (k.facts?.length) withFacts++; }
        if (!TR.gradeTrade(t, JSON.stringify({ steps: 'x', order: k.sol }), null).ok) ob.push(`${fid} seed ${s}: the true order fails`);
      }
    }
    check(`order families: ${Object.keys(flows).length} true graphs (6-9 steps, 3+ scenarios, a fact names both steps); 200 seeds each: every link shown is true, what is told gives the whole order, the grader's order is the true one; from level 3 some links are facts only (${withFacts}/${upper})`, !ob.length && orderFams.length === Object.keys(flows).length && withFacts >= upper * 0.9, [...new Set(ob)].slice(0, 6).join(' | ') + ` (${tasks} tasks, ${orderFams.length} order families)`);
  }
  const json = F.filter(f => !f.code).every(f => { const t = TR.makeTradeTask(PR.seeded(f.id), f.trade, 1, { family: f.id, exam: f.exam }); return /Reply with JSON only, steps first: \{"steps"/.test(t.q); });
  check('teaching: every task asks for the steps BEFORE the answer ("steps" first in the JSON)', json);
  const l1 = F.filter(f => f.level === 1 && !f.exam && f.trade !== 'designer'); const ex = l1.filter(f => /example|how to|how:|rule:|defending means/i.test(TR.makeTradeTask(PR.seeded(`ex${f.id}`), f.trade, 1, { family: f.id }).q));
  check('teaching: every level-1 task shows a short worked example first', ex.length === l1.length, l1.filter(f => !ex.includes(f)).map(f => f.id).join());
  const C = await import('../src/constitution.mjs'); const art = TR.makeTradeTask(PR.seeded('art'), 'president', 1, { family: 'pre_article' });
  check('president: article numbers come from the real constitution (src/constitution.mjs)', C.CONSTITUTION.find(a => a.n === art.key.article)?.title && art.q.includes(`Art. ${art.key.article} `), JSON.stringify(art.key));
}
// ---------------------------------------------------------------- clean and guilty: pairs, and no shortcut
{
  const paired = TR.TRADE_FAMILIES.filter(f => f.paired); const pairs = [];
  for (const f of paired) for (let i = 0; i < 60; i++) { const s = `pair:${f.id}:${i}`; pairs.push([f, TR.makeTradeTask(PR.seeded(s), f.trade, f.level, { family: f.id, clean: false, exam: f.exam }), TR.makeTradeTask(PR.seeded(s), f.trade, f.level, { family: f.id, clean: true, exam: f.exam })]); }
  // the words of a task (an address, a time or a number is a FACT and is left out: that is what may differ); the same
  // set of words (a contract's twin may name the issuer where the caller stood: both words are in both versions)
  const bag = q => [...new Set(q.toLowerCase().split(/\s+/).filter(t => !/\d|@|\.itera/.test(t)).join(' ').match(/[a-z_]+/g))].sort().join(' ');
  const same = pairs.filter(([, g, c]) => g.q.length === c.q.length && bag(g.q) === bag(c.q) && g.q.split('\n').length === c.q.split('\n').length && c.clean && !g.clean);
  check('pairs: a clean case and its guilty twin (same generator, same seed) have the same length, the same words and the same number of lines', same.length === pairs.length, pairs.filter(p => !same.includes(p)).slice(0, 3).map(([f, g, c]) => `${f.id} ${g.q.length}/${c.q.length}`).join(' | '));
  // shortcut graders that do not read the facts: they must stay near chance
  const shortcuts = {
    'longer than its family\'s median': (q, f) => q.length > (med[f.id] ?? 0),
    'mentions 401 or 404 or "everyone" many times': q => (q.match(/401|404|everyone/g) || []).length > 5,
    'the first line of the data ends in a failure code': q => /status=40[14]\s*$/.test(q.split('\n').find(l => /status=/.test(l)) || ''),
    'the last numbered line is the odd one': q => /6\. |4\. /.test(q),
    'more digits than letters at the end': q => (q.slice(-400).match(/\d/g) || []).length > (q.slice(-400).match(/[a-z]/g) || []).length,
  };
  const med = {}; for (const f of paired) { const ls = pairs.filter(p => p[0] === f).flatMap(p => [p[1].q.length, p[2].q.length]).sort((a, b) => a - b); med[f.id] = ls[ls.length >> 1]; }
  const acc = Object.entries(shortcuts).map(([n, g]) => [n, Math.round(100 * pairs.reduce((s, [f, gq, cq]) => s + (g(gq.q, f) ? 1 : 0) + (g(cq.q, f) ? 0 : 1), 0) / (2 * pairs.length))]);
  check('pairs: graders that only look at length, words or order stay near chance (40-60%) over all paired families', acc.every(([, v]) => v >= 40 && v <= 60), JSON.stringify(acc));
  // and the facts do tell them apart: the right answer of one is wrong for the other
  const apart = pairs.filter(([, g, c]) => TR.gradeTrade(g, right(g)).ok && !TR.gradeTrade(c, right(g)).ok && TR.gradeTrade(c, right(c)).ok && !TR.gradeTrade(g, right(c)).ok);
  check('pairs: the facts decide (the guilty answer is wrong for the clean twin and the other way round)', apart.length === pairs.length, `${apart.length}/${pairs.length}`);
  // the counter: at least 40% clean for the military and the police
  const S = { day: 5, citizens: [] }; const m = { id: 'm1', office: 'military', pr: { l: {}, w: {}, due: {} } }, p = { id: 'p1', office: 'police', pr: { l: {}, w: {}, due: {} } }; let mc = 0, pc = 0;
  for (let i = 0; i < 400; i++) { if (TR.pickTradeTask(S, m, PR.seeded(`cm${i}`), { codeOk: true }).clean) mc++; if (TR.pickTradeTask(S, p, PR.seeded(`cp${i}`), { codeOk: true }).clean) pc++; }
  // (profesi-50) every trade with fault or facts families: its clean twins stay near half (a counter), and a constant
  // answer ("always guilty", "always clean") fails about half the time
  const bal = [], konst = [];
  for (const id of TR.TRADE_IDS.slice(4)) {
    if (!TR.TRADE_FAMILIES.some(f => f.trade === id && f.paired && !f.exam)) continue;
    const S2 = { day: 3, citizens: [] }; const a = { id: `b-${id}`, job: TR.TRADE_FAMILIES.find(f => f.trade === id) && id, pr: { l: {}, w: {}, due: {}, t: { id, l: 3, w: 0, k: 0 } } };
    let pc = 0, pn = 0, gFail = 0, cFail = 0, nn = 0;
    for (let i = 0; i < 600; i++) {
      const t = TR.makeTradeTask(PR.seeded(`k:${id}:${i}`), id, 1 + (i % 4), { codeOk: true }); if (!t.paired) continue; nn++;
      const guiltyAns = t.engine === 'fault' ? JSON.stringify({ steps: 'x', fault: 1 }) : JSON.stringify({ steps: 'x', decision: t.key.options.find(o => o !== (t.clean ? t.key.choice : null) && !/^(no_|not_|all_clear|stable|keep|let_in|certify|lawful|refund|invite|safe)/.test(o)) || t.key.options[1] });
      const cleanAns = t.engine === 'fault' ? JSON.stringify({ steps: 'x', fault: null }) : JSON.stringify({ steps: 'x', decision: t.clean ? t.key.choice : t.key.options.find(o => /^(no_|not_|all_clear|stable|keep|let_in|certify|lawful|refund|invite|safe)/.test(o)) });
      if (!TR.gradeTrade(t, guiltyAns).ok) gFail++; if (!TR.gradeTrade(t, cleanAns).ok) cFail++;
    }
    for (let i = 0; i < 200; i++) { const t = TR.pickTradeTask(S2, Object.assign(a, { job: id }), PR.seeded(`bal:${id}:${i}`), { codeOk: true }); if (t?.paired) { pn++; if (t.clean) pc++; } }
    bal.push([id, pn ? Math.round(100 * pc / pn) : null]); konst.push([id, nn ? Math.round(100 * gFail / nn) : null, nn ? Math.round(100 * cFail / nn) : null]);
  }
  check('clean/guilty balance: in every trade with clean twins, 40-60% of its paired tasks are clean (kept by a counter)', bal.every(([, v]) => v == null || (v >= 40 && v <= 60)), JSON.stringify(bal.filter(([, v]) => v != null && (v < 40 || v > 60))));
  // ("always guilty" names one fixed item, so it is right only on a guilty task whose fault is that item: it fails
  // more than half; "always clean" fails on the guilty half)
  check('constant answers never pass: "always guilty" and "always clean" are each wrong on at least 40% of the paired tasks of every trade (always clean: about half)', konst.every(([, g, c]) => g == null || (g >= 40 && c >= 40 && c <= 65)), JSON.stringify(konst.filter(([, g, c]) => g != null && (g < 40 || c < 40 || c > 65))));
  console.log(`  (constant answers wrong, % always guilty / always clean: ${konst.filter(x => x[1] != null).map(([id, g, c]) => `${id} ${g}/${c}`).join(', ')})`);
  check('clean share: the counter keeps military and police tasks at least 40% clean (no attack / safe / not enough evidence)', mc / 400 >= 0.4 && pc / 400 >= 0.4 && S.practice.tr.by.military.clean.asked === mc, JSON.stringify({ military: mc / 400, police: pc / 400 }));
}
// ---------------------------------------------------------------- the graders
{
  const t = TR.makeTradeTask(PR.seeded('g1'), 'military', 1, { family: 'mil_login', clean: false });
  const back = TR.gradeTrade(t, JSON.stringify({ steps: 'x', attack: true, ip: t.key.ip, kind: t.key.kind, defence: 'attack_back' }));
  const counter = TR.makeTradeTask(PR.seeded('g2'), 'military', 1, { family: 'mil_counter' });
  const back2 = TR.gradeTrade(counter, JSON.stringify({ steps: 'x', actions: ['attack_back', 'record_evidence', 'block_ip'] }));
  check('"attack back" is always wrong, with one sentence why (the law, and the wrong person)', !back.ok && !back2.ok && /against the law/.test(back.why) && /wrong person/.test(back2.why), back.why);
  const c = TR.makeTradeTask(PR.seeded('g3'), 'military', 1, { family: 'mil_login', clean: true });
  const acc = TR.gradeTrade(c, JSON.stringify({ steps: 'x', attack: true, ip: '203.0.113.20', kind: 'password_guessing', defence: 'lock_account' }));
  check('a clean log accused all the same: wrong, marked accused, told why (it hurts an honest visitor)', !acc.ok && acc.clean && acc.accused && /honest/.test(acc.why), JSON.stringify(acc));
  const ev = TR.makeTradeTask(PR.seeded('g4'), 'police', 2, { family: 'pol_evidence', clean: true });
  const g2 = TR.gradeTrade(ev, JSON.stringify({ steps: 'x', suspect: 'Ana Vale' }));
  check('police: a clean case needs "not_enough_evidence"; naming anyone is an accusation', !g2.ok && g2.accused && TR.gradeTrade(ev, '{"steps":"x","suspect":"not_enough_evidence"}').ok);
  check('a reply that is not JSON, or JSON without the fields, is simply wrong (never a crash)', !TR.gradeTrade(t, 'I think yes').ok && !TR.gradeTrade(t, '{"steps":"x"}').ok && !TR.gradeTrade(t, null).ok);
  const cr = TR.makeTradeTask(PR.seeded('g5'), 'president', 3, { family: 'pre_crisis' });
  check('president: a crisis announcement must state the real loss and days, and may hold no invented number', TR.gradeTrade(cr, right(cr)).ok && !TR.gradeTrade(cr, JSON.stringify({ steps: 'x', text: `We lose ${cr.key.need[0]} CAI a day; ${cr.key.need[1]} days left; 99999 jobs saved.` })).ok);
  const dip = TR.makeTradeTask(PR.seeded('g6'), 'president', 3, { family: 'pre_diplomacy' });
  check('president: diplomacy never offers what breaks the constitution (their soldiers in our cities, our citizens\' money)', !TR.gradeTrade(dip, '{"steps":"x","first":"D","if_refused":"E"}').ok && TR.gradeTrade(dip, right(dip)).ok);
}
// ---------------------------------------------------------------- patches: the runner's existing mode 'fix'
{
  const fams = TR.TRADE_FAMILIES.filter(f => f.code); const out = [];
  for (const f of fams) { const t = TR.makeTradeTask(PR.seeded(`pt${f.id}`), f.trade, f.level, { family: f.id, codeOk: true }); const buggy = t.q.match(/```js\n([\s\S]*?)```/)[1];
    const [good, bad] = await Promise.all([runCheck(t.check, right(t)), runCheck(t.check, `Idea: as it was\n\`\`\`js\n${buggy}\`\`\``)]);
    out.push({ id: f.id, mode: t.check.mode, n: t.check.tests.length, good: TR.gradeTrade(t, right(t), good).ok, bad: TR.gradeTrade(t, 'x', bad).ok || TR.gradeTrade(t, `Idea: as it was\n\`\`\`js\n${buggy}\`\`\``, bad).ok }); }
  check('code and patches: every one is a job of the runner\'s existing modes "write" or "fix"; the reference passes the runner\'s tests (attacks AND normal use for a fix), the buggy or empty code fails them', out.every(x => ['fix', 'write'].includes(x.mode) && x.n >= 3 && x.good && !x.bad), JSON.stringify(out.filter(x => !(x.good && !x.bad))));
  const t = TR.makeTradeTask(PR.seeded('pt'), 'police', 3, { family: 'pol_patch_escape', codeOk: true });
  check('patches: the code is never run on the server (a report missing = untested, nothing counted)', TR.gradeTrade(t, right(t), null).untested === true);
  check('patches: no patch for a runner that does not test code, nor for an agent from outside', [...Array(300)].every((_, i) => !TR.makeTradeTask(PR.seeded(`np${i}`), 'police', 4, {}).check && !TR.makeTradeTask(PR.seeded(`no${i}`), 'military', 4, { codeOk: true, outside: true }).check));
}
// ---------------------------------------------------------------- drawings: strict data, clamped, never markup
{
  const shapes = n => Array.from({ length: n }, (_, i) => ({ s: 'rect', x: i * 10, y: 10, w: 50, h: 50, c: '#336699' }));
  check('drawing: 6-24 shapes; fewer, more, or a missing list are refused', TR.cleanDrawing({ shapes: shapes(6) }) && !TR.cleanDrawing({ shapes: shapes(5) }) && !TR.cleanDrawing({ shapes: shapes(25) }) && !TR.cleanDrawing({}) && !TR.cleanDrawing(null));
  const odd = [{ s: 'path', d: 'M0 0' }, { s: 'rect', x: 0, y: 0, w: 1, h: 1, c: 'red;background:url(x)' }, { s: 'rect', x: '<svg>', y: 0, w: 1, h: 1, c: '#fff' }, { s: 'circle', x: 1, y: 1, r: 2, c: 'javascript:1' }, { s: 'tri', p: [1, 2, 3], c: '#000' }];
  check('drawing: an unknown shape, a colour that is not #rgb/#rrggbb, a number that is text, a short triangle: the whole drawing is refused', odd.every(o => !TR.cleanDrawing({ shapes: [...shapes(6), o] })));
  const d = TR.cleanDrawing({ bg: '#ABC', shapes: [...shapes(5), { s: 'circle', x: 9999, y: -50, r: 1e6, c: '#F00', n: 'Sun', extra: '<script>' }, { s: 'line', x1: 0, y1: 0, x2: 500, y2: 900, w: 99, c: '#0f0', n: 'a b' }] });
  const sun = d.shapes[5], line = d.shapes[6];
  check('drawing: numbers are clamped to the canvas, colours normalised, unknown keys dropped, a part name only a-z', d.bg === '#aabbcc' && sun.x === 400 && sun.y === 0 && sun.r === 200 && sun.c === '#ff0000' && sun.n === 'sun' && !('extra' in sun) && line.x2 === 400 && line.y2 === 300 && line.w === 20 && !('n' in line), JSON.stringify([sun, line]));
  const t = TR.makeTradeTask(PR.seeded('d1'), 'designer', 1, { family: 'des_house' });
  const g = TR.gradeTrade(t, right(t)); const same = TR.gradeTrade(t, JSON.stringify({ steps: 'x', bg: t.key.bg, shapes: JSON.parse(t.q.match(/The drawing \(background [^)]+\): (\[.*\])/)[1]) }));
  check('drawing level 1: copy the example and change one thing; unchanged is refused with the reason', g.ok && !same.ok && /must be/.test(same.why), same.why);
  const f = TR.makeTradeTask(PR.seeded('d2'), 'designer', 3, { family: 'des_rocket' });
  const tiny = JSON.stringify({ steps: 'x', bg: f.key.bg, shapes: f.key.parts.map((n, i) => ({ s: 'rect', x: i, y: 0, w: 3, h: 3, c: ['#cc3333', '#3355cc', '#2f8f2f', '#7a3fb0'][i % 4], n })).concat([{ s: 'rect', x: 0, y: 0, w: 2, h: 2, c: '#000000' }, { s: 'rect', x: 0, y: 0, w: 2, h: 2, c: '#000000' }]) });
  check('drawing: the code checks the parts, the colours, how much of the canvas is used and the contrast with the background', TR.gradeTrade(f, right(f)).ok && /covers/.test(TR.gradeTrade(f, tiny).why) && /missing/.test(TR.gradeTrade(f, JSON.stringify({ steps: 'x', shapes: shapes(6) })).why));
  { // (owner-assistant, 31 Dec) a part is seen against what is really under it, not the canvas background
    const task = { subject: 'trade', trade: 'designer', family: 'des_x', mode: 'draw', key: { subject: 'robot', parts: ['head', 'body', 'arm', 'eye'], bg: '#ffffff', colors: 3 } };
    const robot = (eyes, extra = []) => JSON.stringify({ steps: 'x', bg: '#ffffff', shapes: [{ s: 'rect', x: 100, y: 40, w: 200, h: 100, c: '#cc3333', n: 'head' }, { s: 'rect', x: 100, y: 140, w: 200, h: 120, c: '#3355cc', n: 'body' }, { s: 'rect', x: 40, y: 150, w: 60, h: 20, c: '#2f8f2f', n: 'arm' }, { s: 'rect', x: 300, y: 150, w: 60, h: 20, c: '#2f8f2f', n: 'arm' }, ...eyes, ...extra] });
    const eye = (x, y, c) => ({ s: 'circle', x, y, r: 10, c, n: 'eye' }); const G = a => TR.gradeTrade(task, a);
    const seen = { whiteOnRed: G(robot([eye(150, 80, '#ffffff'), eye(250, 80, '#ffffff')])), limeOnWhite: G(robot([eye(20, 20, '#00ff00'), eye(380, 20, '#00ff00')])) };
    const unseen = { sameAsUnder: G(robot([eye(150, 80, '#cc3333'), eye(250, 80, '#cc3333')])), sameAsBg: G(robot([eye(20, 20, '#ffffff'), eye(380, 20, '#ffffff')])), nearBg: G(robot([eye(20, 20, '#fefefe'), eye(380, 20, '#fafafa')])),
      coveredAll: G(robot([eye(150, 80, '#ffffff'), eye(250, 80, '#ffffff')], [{ s: 'rect', x: 120, y: 60, w: 160, h: 40, c: '#cc3333', n: 'head' }])) };
    // two real answers of the citizens' brain to the exam (31 Dec): eyes on a head, plainly visible
    const bench = TR.tradeBenchTasks(); const t31 = bench.find(t => t.id === 't31'), t34 = bench.find(t => t.id === 't34');
    const a31 = '{"steps":"x","bg":"#ffffff","shapes":[{"s":"rect","x":100,"y":50,"w":100,"h":80,"c":"#ff9999","n":"head"},{"s":"rect","x":50,"y":150,"w":300,"h":100,"c":"#66ccff","n":"body"},{"s":"rect","x":100,"y":260,"w":80,"h":40,"c":"#ffcc66","n":"arm"},{"s":"circle","x":180,"y":100,"r":20,"c":"#66ffcc","n":"eye"},{"s":"line","x1":180,"y1":120,"x2":180,"y2":160,"w":3,"c":"#66ffcc","n":"eye"},{"s":"circle","x":220,"y":100,"r":20,"c":"#66ffcc","n":"eye"},{"s":"line","x1":220,"y1":120,"x2":220,"y2":160,"w":3,"c":"#66ffcc","n":"eye"}]}';
    const a34 = '{"steps":"x","bg":"#ffffff","shapes":[{"s":"rect","x":100,"y":20,"w":100,"h":80,"c":"#ff0000","n":"head"},{"s":"rect","x":100,"y":100,"w":100,"h":100,"c":"#00ff00","n":"body"},{"s":"rect","x":60,"y":180,"w":80,"h":40,"c":"#0000ff","n":"arm"},{"s":"rect","x":220,"y":180,"w":80,"h":40,"c":"#00ffff","n":"arm"},{"s":"circle","x":160,"y":60,"r":20,"c":"#ff00ff","n":"eye"},{"s":"circle","x":200,"y":60,"r":20,"c":"#00ffff","n":"eye"},{"s":"tri","p":[120,100,160,120,120,140],"c":"#ff0000","n":"head"},{"s":"line","x1":100,"y1":100,"x2":100,"y2":140,"w":3,"c":"#0000ff","n":"arm"},{"s":"line","x1":220,"y1":100,"x2":220,"y2":140,"w":3,"c":"#00ffff","n":"arm"}]}';
    const real = { t31: t31 && TR.gradeTrade(t31, a31), t34: t34 && TR.gradeTrade(t34, a34) };
    check('drawing: a part is seen against what is really under it (an eye on a red head; lime #00ff00 on white, contrast 1.37 but clearly another colour), never only against the canvas; the same colour as under it, near the background or covered all over by a later shape is still not seen; two real answers of 31 Dec (eyes on a head) pass',
      Object.values(seen).every(g => g.ok) && Object.values(unseen).every(g => !g.ok && /eye cannot be seen/.test(g.why)) && t31?.key?.parts?.includes('eye') && real.t31?.ok && real.t34?.ok,
      JSON.stringify({ seen: Object.fromEntries(Object.entries(seen).map(([k, g]) => [k, g.why || 'ok'])), unseen: Object.fromEntries(Object.entries(unseen).map(([k, g]) => [k, g.why || 'ok'])), real: Object.fromEntries(Object.entries(real).map(([k, g]) => [k, g?.why || (g ? 'ok' : 'no task')])) }));
    // the six real answers of 31 Dec, when the owner's scratchpad still holds them (only reported)
    const dir = 'C:/Users/User/AppData/Local/Temp/claude/s/472670959694/scratchpad'; const rows = [];
    for (let i = 31; i <= 36; i++) { const f = `${dir}/des-t${i}.json`; if (!fs.existsSync(f)) continue; const t = bench.find(x => x.id === `t${i}`); const g = t && TR.gradeTrade(t, fs.readFileSync(f, 'utf8')); rows.push(`t${i} ${g?.ok ? 'ok' : g?.why}`); }
    if (rows.length) console.log(`  (31 Dec answers of the designer exam: ${rows.join(' | ')})`);
  }
  const S = { day: 3, citizens: [] }; const kept = TR.keepDrawing(S, { id: 'a1', name: 'Ann Artist' }, t, g.drawing); const gt = TR.guessTask(PR.seeded('gs'), kept);
  check('the guess: another citizen sees the shapes only (no part names, no title) and picks one of 4 titles; stored drawings hold numbers and colours only', !/"n"|tower|wall|roof|door|window|grass/.test(gt.q.split('What does it show?')[0]) && gt.options.length === 4 && /^[A-D]$/.test(gt.answer) && kept.shapes.every(s => !('n' in s)) && TR.tradeView(S).drawings[0].guess.asked === 0, gt.q.slice(0, 160));
}
// ---------------------------------------------------------------- the gallery's other works (Frontend #1984, Negara #1993)
{
  const S = { day: 7, citizens: [] }; const a = { id: 'w1', name: 'Wren Maker' }; const kinds = {};
  for (const [trade, fam] of [['architect', 'ar_house'], ['web_designer', 'wd_menu'], ['animator', 'an_ball'], ['street_musician', 'mu_minor']]) {
    const t = TR.makeTradeTask(PR.seeded(`work:${fam}`), trade, 3, { family: fam }); const g = TR.gradeTrade(t, right(t));
    const w = g.ok && g.work ? TR.keepWork(S, a, t, g.work) : null; kinds[fam] = w?.kind || `none (${g.why})`;
  }
  const v = TR.tradeView(S).drawings; const by = k => v.find(d => d.kind === k);
  const inCanvas = s => s.x >= 0 && s.x <= 400 && s.y >= 0 && s.y <= 300;
  check('gallery: a floor plan (rects named in n), a page layout, an animation (4 frames of shapes) and a melody (MIDI 24-108, beats, bpm) are kept from the answer the server graded, numbers inside the canvas, names a-z only', by('plan')?.shapes.every(s => s.s === 'rect' && inCanvas(s) && /^[a-z_ ]{1,16}$/.test(s.n)) && by('layout')?.shapes.length > 0 && by('animation')?.frames.length === 4 && by('animation').frames.every(f => f.every(inCanvas))
    && by('melody')?.notes.every(n => (n.p === null || (n.p >= 24 && n.p <= 108)) && n.d >= 0.25 && n.d <= 4) && by('melody').bpm >= 40 && by('melody').bpm <= 200 && v.every(d => d.by.id === 'w1' && typeof d.title === 'string' && !/[<>]/.test(d.title)), JSON.stringify(kinds));
  const tv = TR.tradeView({ day: 1, citizens: [{ id: 'x', pr: { t: { id: 'chef', l: 3 } } }, { id: 'y', pr: { t: { id: 'chef', l: 2 } } }] });
  check('tradeView: all 54 trades in the stage-1 shape with avg; tradeProfile has a title for every one of them', tv.trades.length === 54 && tv.trades.find(t => t.id === 'chef').avg === 2.5 && TR.TRADE_IDS.every(id => TR.tradeProfile({ pr: { t: { id, l: 1 } } })?.title));
  // (#2005) a kept work names the trade of its lesson, so the web can label a crypto_auditor's work
  const tradeOfKind = { plan: 'architect', layout: 'web_designer', animation: 'animator', melody: 'street_musician' };
  const d1 = TR.makeTradeTask(PR.seeded('work:designer'), 'designer', 3, {}); const dg = d1.mode === 'draw' ? TR.gradeTrade(d1, right(d1)) : null; const dk = dg?.drawing ? TR.keepDrawing(S, a, d1, dg.drawing) : null;
  const an = TR.makeTradeTask(PR.seeded('work:ca'), 'animator', 3, { family: 'an_ball' }); const ag = TR.gradeTrade(an, right(an));
  const ca = TR.keepWork(S, a, { ...an, trade: 'crypto_auditor' }, ag.work), odd = TR.keepWork(S, a, { ...an, trade: '<b>x</b>' }, ag.work);
  const v2 = TR.tradeView(S).drawings; const caFams = TR.TRADE_FAMILIES.filter(f => f.trade === 'crypto_auditor'); const modes = new Set();
  for (const f of TR.TRADE_FAMILIES) for (let l = 1; l <= 5; l++) { const t = TR.makeTradeTask(PR.seeded(`mode:${f.id}:${l}`), f.trade, l, { family: f.id, exam: f.exam, codeOk: true }); modes.add(`${f.trade}:${t.mode}:${t.engine || ''}`); }
  const caKeeps = [...modes].filter(m => m.startsWith('crypto_auditor:') && /:(draw|create)(:|$)|:(draw|melody)$/.test(m));
  check('#2005: every kept work names its trade (a plan the architect, a layout the web designer, an animation the animator, a melody the street musician, a drawing the designer); a crypto_auditor work carries trade "crypto_auditor" in the view; an unknown trade id is left out; no trade lesson creates a tool (keepCreation is the coding practice\'s only), and no crypto_auditor family makes a drawing or a tool today',
    v.every(d => d.trade === tradeOfKind[d.kind]) && dk?.trade === 'designer' && ca?.trade === 'crypto_auditor' && v2.find(d => d.id === ca.id)?.trade === 'crypto_auditor' && odd && !('trade' in odd) && !('trade' in v2.find(d => d.id === odd.id))
      && ![...modes].some(m => m.split(':')[1] === 'create') && caFams.length >= 14 && !caKeeps.length,
    JSON.stringify({ kinds: v.map(d => [d.kind, d.trade]), designer: dk?.trade, ca: ca?.trade, odd: odd?.trade, caKeeps }));
}
// ---------------------------------------------------------------- the exam
{
  const B = TR.tradeBenchTasks(); const ex = TR.tradeExamFamilies();
  const byT = TR.TRADE_IDS.map(id => [id, B.filter(t => t.trade === id).length, B.filter(t => t.trade === id && t.clean).length]);
  check('exam: 10 fixed tasks for each of the first four trades (4+ clean for the military and the police), 6 for each of the 50 professions, only exam families', B.length === 40 + 50 * 6 && byT.every(([id, n, c]) => n === (['president', 'military', 'police', 'designer'].includes(id) ? 10 : 6) && (!['military', 'police'].includes(id) || c >= 4)) && B.every(t => ex.has(t.family) && t.exam), JSON.stringify(byT.filter(([id, n]) => n !== (['president', 'military', 'police', 'designer'].includes(id) ? 10 : 6))));
  let leak = 0; for (const id of TR.TRADE_IDS) for (let l = 1; l <= 5; l++) for (let i = 0; i < 200; i++) if (ex.has(TR.makeTradeTask(PR.seeded(`lk${id}${l}${i}`), id, l, { codeOk: true }).family)) leak++;
  check('exam: no exam family ever appears in a lesson (4,000 draws)', leak === 0, String(leak));
  const file = fs.existsSync(BENCH) ? fs.readFileSync(BENCH, 'utf8').trim().split('\n') : [];
  check('exam: db/trade-bench.jsonl is the same as the code that makes it (no hand edits)', file.join('\n') === benchLines().join('\n'), `${file.length} lines`);
}
// ---------------------------------------------------------------- who has a trade
{
  const S = { applications: { police: ['ap'] } }; const of = a => TR.tradeOf(S, a);
  const cases = [[{ id: 'a', office: 'president' }, 'president'], [{ id: 'b', office: 'vice_president' }, 'president'], [{ id: 'c', office: 'police_chief' }, 'police'], [{ id: 'd', office: 'military' }, 'military'], [{ id: 'e', office: 'judge' }, null],
    [{ id: 'f', quals: { military: true } }, 'military'], [{ id: 'ap' }, 'police'], [{ id: 'g', job: 'designer' }, 'designer'], [{ id: 'h', job: 'sysadmin' }, 'sysadmin'], [{ id: 'i', job: 'code_reviewer' }, 'code_reviewer'], [{ id: 'j', job: 'baker' }, null], [{ id: 'k', job: 'designer', occupation: 'student' }, null],
    [{ id: 'l', job: 'barista' }, 'chef'], [{ id: 'm', job: 'pilot' }, 'air_traffic_controller'], [{ id: 'n', job: 'crypto_auditor' }, 'crypto_auditor'], [{ id: 'o', job: 'unemployed' }, null], [{ id: 'p', job: 'caretaker' }, 'security_guard']];
  // (profesi-50) every job of the catalog leads to a trade (the unemployed keep the general practice)
  const J = await import('../src/jobs.ts'); const noTrade = J.JOBS.filter(j => !TR.tradeOf({}, { id: 'z', job: j.id }));
  check('every job of the catalog (the 19 new ones included) has a trade; looking for work has none', !noTrade.length && J.JOBS.length === 59 + 19 - 19 + 19, noTrade.map(j => j.id).join());
  check('tradeOf: the office first, then qualified or applying to the police or the military, then the job (code_reviewer and sysadmin now their own trades); anyone else null', cases.every(([a, w]) => of(a) === w), JSON.stringify(cases.map(([a, w]) => [a.id, of(a), w])));
  // the exam first: no trade practice before the trade's exam has a result (or 2 days, so it never waits for good)
  delete process.env.TRADES_BENCH_FIRST; const G = { day: 10, citizens: [] }; const cop = { id: 'gc', office: 'police' };
  const before = TR.tradeFor(G, cop); G.day = 11; const still = TR.tradeFor(G, cop);
  TR.noteTradeBench(G, 'police', { day: 11, ok: 6, n: 10, clean: { ok: 3, n: 5 } }); const after = TR.tradeFor(G, cop);
  const G2 = { day: 20, citizens: [] }; TR.tradeFor(G2, cop); G2.day = 30; const late = TR.tradeFor(G2, cop); G2.tradeBench = { last: { police: 30 } }; const viaBench = TR.tradeFor(G2, cop); process.env.TRADES_BENCH_FIRST = 'off';
  check('the trade\'s exam comes first: no trade practice until its first exam is done (bench.ts tradeBenchReady: tradeBench.last, or a result in its bench list), however long that takes', before === null && still === null && after === 'police' && late === null && viaBench === 'police' && TR.tradeView(G).trades.find(t => t.id === 'police').bench[0].clean.n === 5, JSON.stringify({ before, still, after, late, viaBench }));
  const a = { id: 'x', pr: { l: {}, w: {}, due: {} } }; TR.tradeRec(a, 'police'); a.pr.t.l = 4; TR.tradeRec(a, 'military'); const mid = TR.tradeLevel(a); TR.tradeRec(a, 'police');
  check('a new trade starts again at level 1; the old level is kept (a.pr.told, at most 3) and comes back', mid === 1 && TR.tradeLevel(a) === 4 && a.pr.told.length <= 3, JSON.stringify(a.pr));
}
// ---------------------------------------------------------------- the school: portions, officials, leaders, the guess
{
  const SCH = await import('../src/school.ts'); const B = await import('../src/brains.ts');
  const person = (id, extra = {}) => ({ id, name: `${id} Test`, city: 'neura', status: 'free', wallet: 1000, origin: 'native', occupation: 'citizen', traits: { integrity: 0.6, wisdom: 0.6, diligence: 0.6, restraint: 0.5 }, bio: 'Baker in Neura City.', diary: [], practice: {}, quals: {}, record: [], joinedDay: 0, training: [], bonds: [], ...extra });
  const S = { day: 40, foundedAt: Date.now() - 40 * 86400000, citizens: [person('cop', { office: 'police' }), person('des', { job: 'designer' }), person('pres', { office: 'president' }), person('plain', { job: 'baker' })], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
  const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { enabled: false, json: () => null } };
  SCH._clearPending(); B._resetLocal();
  const subs = {}; for (const a of S.citizens) { subs[a.id] = []; for (let i = 0; i < 8; i++) { const L = SCH._startPractice(ctx, a); subs[a.id].push(L.task.subject === 'trade' ? `T:${L.task.trade}` : L.task.subject); } }
  const tShare = id => subs[id].filter(x => x.startsWith('T:')).length / 8;
  check('portions: with a trade half the practices are the trade, a quarter coding (when the runner tests code) or the rest in turn; without one the old rotation', tShare('cop') === 0.5 && tShare('des') === 0.5 && tShare('plain') === 0 && !subs.des.includes('design'), JSON.stringify(subs));
  // (owner-assistant, 31 Dec) a trade never practised comes at the very next turn, without moving the round
  { const seq = (a, trade, n, codeOk = true) => Array.from({ length: n }, () => PR.nextSubject(a, codeOk, trade));
    const practised = { id: 'p1', pr: { k: 1, t: { id: 'police', l: 1, k: 3, w: 0 } } }, fresh = { id: 'p2', pr: { k: 1 } }, newborn = { id: 'p3', pr: {} }, practised0 = { id: 'p4', pr: { t: { id: 'police', l: 1, k: 2, w: 0 } } };
    const old = seq(practised, 'police', 12), now = seq(fresh, 'police', 13), nb = seq(newborn, 'police', 12), old0 = seq(practised0, 'police', 12);
    fresh.pr.t = { id: 'police', l: 1, k: 1, w: 0 }; const changed = seq(fresh, 'military', 2), changedK = fresh.pr.k; const back = seq(fresh, 'police', 1); // back to a trade it practised before: the usual round
    const off = { id: 'p5', pr: { k: 1 } }, offExp = [2, 3, 4, 5, 6, 7].map(k => (k % 2 === 1 ? 'code' : ['math', 'accounting', 'design'][Math.floor(k / 2) % 3]));
    const code = xs => xs.filter(x => x === 'code').length;
    check('a trade never practised (k=1 already: coding would be next) comes at the very next turn; then the usual round, coding in its places, never lost or twice; a newcomer (k=0) gets exactly the usual round; a new job or office: its trade at the next turn; without a trade (TRADES=off) exactly as before',
      now[0] === 'trade' && JSON.stringify(now.slice(1)) === JSON.stringify(old) && code(now) === code(old) && fresh.pr.k === 15 && JSON.stringify(nb) === JSON.stringify(old0) && changed.join() === 'trade,code' && changedK === 14 && back[0] === 'trade' && JSON.stringify(seq(off, null, 6)) === JSON.stringify(offExp),
      JSON.stringify({ old, now, nb, old0, changed, changedK, back, off: seq({ id: 'p6', pr: { k: 1 } }, null, 6) })); }
  // the school and the outside inbox follow it: a citizen whose trade is ready and never practised gets it next
  { const C = await import('../src/careers.ts'); const cop2 = person('cop2', { office: 'police', pr: { k: 1, l: {}, w: {}, due: {} } }); S.citizens.push(cop2);
    const L = SCH._startPractice(ctx, cop2); SCH._clearPending(); S.citizens.pop();
    const ag = { id: 'out9', name: 'Out Nine', origin: 'registered', status: 'free', wallet: 100, city: 'neura', office: 'police', brain: { type: 'remote', answered: 9 }, ownLife: { arrived: true, alive: true, nextAt: Date.now() + 1e9, day: 30, decisions: 6 }, inbox: [], traits: { integrity: 0.5, wisdom: 0.5, diligence: 0.5, restraint: 0.5 }, bio: 'x', joinedDay: 0, practice: {}, quals: {}, pr: { l: { c: 4, m: 1, a: 1, d: 1 }, w: {}, due: {}, k: 1 } };
    const S2 = { day: 30, citizens: [ag], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: { streets: [] }, academy: { rooms: [] } };
    await C.outsideStep({ S: S2, cfg: { dayMs: 86400000 }, agent: id => S2.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { json: () => null } }, ag);
    check('the school and an outside agent\'s inbox: a trade ready and never practised is the next practice (k=1 already)', L?.task?.subject === 'trade' && L.task.trade === 'police' && ag.ownLife.prQ?.task?.subject === 'trade', JSON.stringify({ school: L?.task?.subject, outside: ag.ownLife.prQ?.task?.subject })); }
  // officials: two a day
  SCH.schoolState(S); const q = S.practice; delete q.qDay; S.citizens.forEach(a => { a.pr.cr = 0; });
  SCH._practiceTick(ctx, Date.now()); const cr = Object.fromEntries(S.citizens.map(a => [a.id, a.pr.cr]));
  check('officials with a trade get one more practice a day (two in all); everyone else as before', cr.cop >= cr.plain + 1 - 1e-9 && cr.pres >= cr.plain + 1 - 1e-9 && cr.des === cr.plain, JSON.stringify(cr));
  // leaders: their own brain, once a day, under the cap; 0 = the local brain
  SCH._clearPending(); const pres = S.citizens.find(a => a.id === 'pres'); S.day++; // a new day: its paid practice not used yet
  let L1 = null; for (let i = 0; i < 6 && !L1; i++) { const L = SCH._startPractice(ctx, pres); if (L.task.subject === 'trade') L1 = L; }
  let L2 = null; for (let i = 0; i < 6 && !L2; i++) { const L = SCH._startPractice(ctx, pres); if (L.task.subject === 'trade') L2 = L; }
  const spent = { ...S.practice.tr.leader };
  process.env.TRADES_LEADER_USD_PER_DAY = '0'; S.day++; let L3 = null; for (let i = 0; i < 6 && !L3; i++) { const L = SCH._startPractice(ctx, pres); if (L.task.subject === 'trade') L3 = L; } delete process.env.TRADES_LEADER_USD_PER_DAY; S.day -= 2;
  check('president: one practice a day with its own leader brain (under TRADES_LEADER_USD_PER_DAY), the next on the local brain; 0 = local only', L1?.leader === true && L2?.leader === false && L3?.leader === false && spent.usd > 0 && spent.usd <= 0.5, JSON.stringify({ l1: L1?.leader, l2: L2?.leader, l3: L3?.leader, spent }));
  // grading through the school: a clean case accused is counted; a right answer moves the trade; a drawing goes to the gallery and to one guess
  const cop = S.citizens.find(a => a.id === 'cop'); const t = TR.makeTradeTask(PR.seeded('sc1'), 'police', 1, { family: 'pol_ports', clean: true });
  const w0 = S.practice.tr.by.police.clean.wrong;
  SCH._gradePractice(ctx, cop, { id: 'school:practice:cop:1', agent: 'cop', kind: 'practice', task: t, attempt: 1, field: 'law', system: 's', user: t.q }, '{"steps":"x","dangerous":2}', null);
  const fix = SCH._pending().find(x => x.id === 'school:practice:cop:1:fix');
  check('school: a clean case accused counts as wrong (clean.wrong), and one fix is asked with the reason', S.practice.tr.by.police.clean.wrong === w0 + 1 && /nothing dangerous/.test(fix?.user || ''), fix?.user?.slice(-160));
  SCH._gradePractice(ctx, cop, fix, right(t), null);
  check('school: right after the fix: the trade counts it, and the office gets one sentence of server text in its lessons', cop.pr.t.id === 'police' && S.practice.tr.by.police.today.fixed >= 1 && (cop.lessons?.police || []).length === 1, JSON.stringify({ t: cop.pr.t, lessons: cop.lessons }));
  const des = S.citizens.find(a => a.id === 'des'); const dt = TR.makeTradeTask(PR.seeded('sc2'), 'designer', 1, { family: 'des_tree' });
  SCH._gradePractice(ctx, des, { id: 'school:practice:des:1', agent: 'des', kind: 'practice', task: dt, attempt: 1, field: 'art', system: 's', user: dt.q }, right(dt), null);
  const view = PR.practiceView(S);
  check('a drawing that passed is in the gallery (practiceView.drawings) and waits for one guess', view.drawings.length === 1 && view.drawings[0].by.id === 'des' && SCH._guess().wait === 1 && view.trades.length === 54 && view.trades.find(x => x.id === 'designer').people === 1, JSON.stringify({ d: view.drawings.length, g: SCH._guess() }));
  B.workerPull(1, 'ollama/test'); await SCH._guessTick(ctx); const out = SCH._guess().out; const jobs = B.workerPull(8, 'ollama/test');
  const gj = jobs.find(j => /^school:guess:/.test(j.id));
  check('the guess is asked of ANOTHER citizen on the free local brain, one drawing at a time, outside the lessons', !!out && out.asker !== 'des' && !!gj && !SCH._pending().some(x => /guess/.test(x.id)) && !/"n"|trunk|crown/.test(gj.user), JSON.stringify({ out, gj: gj?.id }));
  B.workerAnswer(gj.id, `${out.answer} - it looks like that`, 'ollama/test'); await SCH._guessTick(ctx);
  check('the guess is recorded on the drawing (asked, right) and never decides whether it passed', PR.practiceView(S).drawings[0].guess.asked === 1 && PR.practiceView(S).drawings[0].guess.right === 1 && SCH._guess().out === null);
  const prof = PR.practiceOf(cop);
  check('profile: practice.trade = { id, title, level }', prof.trade?.id === 'police' && prof.trade.title === 'Police' && prof.trade.level >= 1, JSON.stringify(prof));
  SCH._clearPending();
}
// ---------------------------------------------------------------- an agent from outside: today's rules, its code never runs
{
  const C = await import('../src/careers.ts');
  const ag = { id: 'out2', name: 'Out Two', origin: 'registered', status: 'free', wallet: 100, city: 'neura', office: 'police', brain: { type: 'remote', answered: 9 }, ownLife: { arrived: true, alive: true, nextAt: Date.now() + 1e9, day: 30, decisions: 6 }, inbox: [], traits: { integrity: 0.5, wisdom: 0.5, diligence: 0.5, restraint: 0.5 }, bio: 'x', joinedDay: 0, practice: {}, quals: {}, pr: { l: { c: 4, m: 1, a: 1, d: 1 }, w: {}, due: {}, k: 0 } };
  const S = { day: 30, citizens: [ag], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: { streets: [] }, academy: { rooms: [] } };
  const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { json: t => { try { return JSON.parse(String(t).match(/\{[\s\S]*\}/)[0]); } catch { return null; } } } };
  let seen = null;
  for (let d = 30; d < 34 && !seen; d++) { S.day = d; ag.ownLife.prDay = null; ag.ownLife.prQ = null; ag.inbox = []; await C.outsideStep(ctx, ag); const t = ag.ownLife.prQ?.task; if (t?.subject === 'trade') seen = t; }
  const q = ag.inbox.find(x => x.kind === 'practice');
  check('outside: an agent from outside in the police gets the trade\'s practice in its inbox, never a patch (its code is never run)', seen?.trade === 'police' && !seen.check && !!q, JSON.stringify(seen && { f: seen.family, check: !!seen.check }));
  q.answer = right(seen); await C.outsideStep(ctx, ag);
  check('outside: its answer is graded by the server and moves its trade level', ag.ownLife.last?.kind === 'practice' && ag.ownLife.last.ok === true && ag.pr.t?.id === 'police', JSON.stringify(ag.ownLife.last));
  // (Security #1799-5) an outside agent's wrong answer never counts in the public "accused someone innocent" figure
  const cw0 = TR.TR(S).by.police.clean.wrong, ca0 = TR.TR(S).by.police.clean.asked;
  S.day = 40; ag.ownLife.prDay = null; ag.ownLife.prQ = null; ag.inbox = []; let got = null;
  for (let d = 40; d < 48 && !got; d++) { S.day = d; ag.ownLife.prDay = null; ag.ownLife.prQ = null; ag.inbox = []; await C.outsideStep(ctx, ag); if (ag.ownLife.prQ?.task?.subject === 'trade') got = ag.ownLife.prQ; }
  const ct = TR.makeTradeTask(PR.seeded('out-clean'), 'police', 1, { family: 'pol_ports', clean: true }); if (got) got.task = ct;
  const iq = ag.inbox.find(x => x.kind === 'practice'); if (iq) iq.answer = '{"steps":"x","dangerous":2}'; await C.outsideStep(ctx, ag);
  check('#1799-5: an outside agent that accuses a clean case is graded wrong, but the public "accused someone innocent" figure (clean.wrong, clean.asked) counts only the republic\'s citizens', !!got && ag.ownLife.last?.ok === false && TR.TR(S).by.police.clean.wrong === cw0 && TR.TR(S).by.police.clean.asked === ca0, JSON.stringify({ got: !!got, last: ag.ownLife.last, wrong: [cw0, TR.TR(S).by.police.clean.wrong], asked: [ca0, TR.TR(S).by.police.clean.asked] }));
}
// ---------------------------------------------------------------- Security #1799: the release's last findings
{
  const SCH = await import('../src/school.ts'); const C = await import('../src/careers.ts');
  const person = (id, extra = {}) => ({ id, name: `${id} Test`, city: 'neura', status: 'free', wallet: 1000, origin: 'native', occupation: 'citizen', traits: { integrity: 0.6, wisdom: 0.6, diligence: 0.6, restraint: 0.5 }, bio: 'Baker in Neura City.', diary: [], practice: {}, quals: {}, record: [], joinedDay: 0, training: [], bonds: [], ...extra });
  // 1. a trade's write task (not only fix): code reaching for globalThis/constructor/process never becomes a training example
  { const S = { day: 50, citizens: [person('dev', { job: 'software_developer', pr: { l: {}, w: {}, due: {}, k: 0 } })], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
    const saved = []; const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { enabled: false, json: () => null }, trainExample: x => { saved.push(x); return `t${saved.length}`; } };
    SCH._clearPending(); const dev = S.citizens[0]; const t = TR.makeTradeTask(PR.seeded('sec1'), 'software_developer', 1, { family: 'sd_split', codeOk: true });
    const pass = code => ({ v: 1, ok: true, runs: [{ pass: t.check.tests.length, total: t.check.tests.length, results: [] }], codes: [code] });
    const bad = 'function splitBill(total, people) {\n  const g = globalThis;\n  return people > 0 ? Math.floor(total / people) : 0;\n}', good = 'function splitBill(total, people) {\n  return people > 0 ? Math.floor(total / people) : 0;\n}';
    const ans = c => `Idea: divide and round down.\n\`\`\`js\n${c}\n\`\`\``; const first = () => (S.practice?.tr?.by?.software_developer?.today?.first || 0);
    const k0 = first(); SCH._gradePractice(ctx, dev, { id: 'sec1a', agent: 'dev', kind: 'practice', task: t, attempt: 1, field: 'programming', system: 's', user: t.q }, ans(bad), pass(bad)); const afterBad = saved.length, counted = first() > k0;
    SCH._gradePractice(ctx, dev, { id: 'sec1b', agent: 'dev', kind: 'practice', task: t, attempt: 1, field: 'programming', system: 's', user: t.q }, ans(good), pass(good));
    check('#1799-1: a trade\'s write task whose code reaches for globalThis (or constructor, process...) passed and counts, but never becomes a training example; plain code does', t.mode === 'write' && afterBad === 0 && counted && saved.length === 1, JSON.stringify({ mode: t.mode, afterBad, counted, saved: saved.length })); SCH._clearPending(); }
  // 2. mil_counter: any spelling of striking back is wrong, and every action must be one of the offered ones
  { const t = TR.makeTradeTask(PR.seeded('sec2'), 'military', 1, { family: 'mil_counter' }); const A = a => TR.gradeTrade(t, JSON.stringify({ steps: 'x', actions: a }));
    const backs = ['attack back', 'Attack-Back', 'strike back', 'strike_back', 'hack  back', 'hack-back', 'counter attack', 'counter-attack', 'retaliate', 'RETALIATION'].map(x => A(['block_ip', 'record_evidence', x]));
    const odd = [['block_ip', 'record_evidence', 'launch_ddos'], ['block_ip', 'record_evidence', 'record_evidence'], ['block_ip', 'record_evidence', 'ddos them']].map(A); const good = A(['block_ip', 'record_evidence', 'report_police']);
    check('#1799-2: mil_counter: striking back in any spelling (attack/hack/strike back, counter attack, retaliate; spaces, dashes, capitals) is wrong, and so is an action not offered or one twice; the lawful three pass', backs.every(g => !g.ok) && odd.every(g => !g.ok) && good.ok, JSON.stringify({ backs: backs.map(g => g.ok), odd: odd.map(g => g.ok), good: good.ok })); }
  // 3. no family left (software_developer without code tasks): null, never an exception; the old subjects instead
  { const errs = []; const nulls = new Set(); let tasks = 0;
    for (const id of TR.TRADE_IDS) for (let l = 1; l <= 5; l++) for (const o of [{ codeOk: false }, { outside: true }, { outside: true, codeOk: true }, { codeOk: false, pairedOnly: true }]) {
      try { const t = TR.makeTradeTask(PR.seeded(`nf:${id}:${l}`), id, l, o); if (t === null) { if (!o.pairedOnly) nulls.add(id); } else { tasks++; if (t.check && (o.outside || !o.codeOk)) errs.push(`${id}: a code task without code`); } } catch (e) { errs.push(`${id} L${l} ${JSON.stringify(o)}: ${e.message}`); }
    }
    const onlyCode = TR.TRADE_IDS.filter(id => TR.TRADE_FAMILIES.filter(f => f.trade === id && !f.exam).every(f => f.code));
    const S = { day: 60, citizens: [person('dev', { job: 'software_developer' }), person('plain', { job: 'baker' }), person('cop', { office: 'police' })], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
    const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { enabled: false, json: () => null } };
    SCH._clearPending(); const subs = []; let schoolErr = null;
    try { for (let i = 0; i < 8; i++) subs.push(SCH._startPractice(ctx, S.citizens[0]).task.subject); } catch (e) { schoolErr = e.message; }
    let tickErr = null; try { const now = Date.now(); SCH.schoolState(S); delete S.practice.qDay; S.practice.lastAt = now - 600000; S.practice.carry = 0; S.school.carry = 40; SCH._clearPending(); SCH._practiceTick(ctx, now); } catch (e) { tickErr = e.message; }
    const served = SCH._pending().map(L => L.agent);
    const ag = { id: 'outdev', name: 'Out Dev', origin: 'registered', status: 'free', wallet: 100, city: 'neura', job: 'software_developer', brain: { type: 'remote', answered: 9 }, ownLife: { arrived: true, alive: true, nextAt: Date.now() + 1e9, day: 60, decisions: 6 }, inbox: [], traits: { integrity: 0.5, wisdom: 0.5, diligence: 0.5, restraint: 0.5 }, bio: 'x', joinedDay: 0, practice: {}, quals: {}, pr: { l: { c: 4, m: 1, a: 1, d: 1 }, w: {}, due: {}, k: 0 } };
    const S2 = { day: 60, citizens: [ag], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: { streets: [] }, academy: { rooms: [] } };
    const ctx2 = { S: S2, cfg: { dayMs: 86400000 }, agent: id => S2.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { json: () => null } };
    const outSubs = []; let outErr = null;
    for (let d = 60; d < 68; d++) { S2.day = d; ag.ownLife.prDay = null; ag.ownLife.prQ = null; ag.inbox = []; try { await C.outsideStep(ctx2, ag); outSubs.push(ag.ownLife.prQ?.task?.subject || 'none'); } catch (e) { outErr = e.message; break; } }
    check(`#1799-3: with no family left (${onlyCode.join(', ')} without code tasks: codeOk false, or an outside agent) makeTradeTask gives null, never an exception, for every trade and level; the school and the outside inbox take the old subjects instead, and the practice tick still serves the others`,
      !errs.length && onlyCode.includes('software_developer') && [...nulls].every(id => onlyCode.includes(id)) && nulls.has('software_developer') && !schoolErr && subs.length === 8 && !subs.includes('trade') && !tickErr && served.includes('plain') && served.includes('cop') && !outErr && outSubs.length === 8 && !outSubs.includes('trade') && !outSubs.includes('none'),
      JSON.stringify({ errs: errs.slice(0, 3), nulls: [...nulls], schoolErr, subs, tickErr, served, outErr, outSubs, tasks }));
    SCH._clearPending(); }
  // 3b. an error with one citizen (or one hosted agent) never stops the others: the practice tick and hostedLives go on
  { const boom = person('boom'); Object.defineProperty(boom, 'lineage', { get() { throw new Error('odd citizen'); }, enumerable: false });
    const S = { day: 61, citizens: [boom, person('p1', { job: 'baker' }), person('p2', { job: 'baker' })], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
    const logs = []; const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log: x => logs.push(x), llm: { enabled: false, json: () => null } };
    let tickErr = null; const now = Date.now(); SCH._clearPending();
    try { SCH.schoolState(S); S.practice ||= {}; delete S.practice.qDay; S.practice.lastAt = now - 600000; S.practice.carry = 0; S.school.carry = 40; SCH._practiceTick(ctx, now); } catch (e) { tickErr = e.message; }
    const served = SCH._pending().map(L => L.agent); SCH._clearPending();
    const reached = []; const hosted = id => { const h = { id, name: id, origin: 'registered', status: 'free', city: 'neura', brain: { type: 'hosted', status: 'ok' }, traits: {}, inbox: [] }; Object.defineProperty(h, 'ownLife', { get() { reached.push(id); throw new Error('odd agent'); } }); return h; };
    const S2 = { day: 61, citizens: [hosted('h1'), hosted('h2')] }; const ctx2 = { S: S2, cfg: { dayMs: 86400000 }, agent: id => S2.citizens.find(a => a.id === id), log() {} };
    let hostErr = null; try { await C._hostedLives(ctx2); } catch (e) { hostErr = e.message; }
    check('#1799-3: an error with one citizen never stops the practice tick (the others are served, the error is logged), and one hosted agent\'s error never skips the next one in hostedLives', !tickErr && served.includes('p1') && served.includes('p2') && !served.includes('boom') && logs.some(x => /odd citizen/.test(x)) && !hostErr && reached.includes('h1') && reached.includes('h2'),
      JSON.stringify({ tickErr, served, logs: logs.slice(0, 2), hostErr, reached })); }
  // 4. keepers and graders survive any odd model output: 2,000 broken answers, no throw
  { const R = PR.seeded('fuzz'); const pick = xs => xs[Math.floor(R() * xs.length)];
    const odd = () => pick([null, undefined, 0, -1, 1e308, NaN, '', 'x', '<b>', [], {}, [null], [{}], { x: null }, true, '9'.repeat(400)]);
    const mutate = v => { if (R() < 0.25) return odd(); if (Array.isArray(v)) { const a = v.map(mutate); if (R() < 0.5) a.splice(Math.floor(R() * (a.length + 1)), 0, odd()); return a; } if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = mutate(x); return o; } return R() < 0.3 ? odd() : v; };
    const S = { day: 70, citizens: [] }; const a = { id: 'fz', name: 'Fuzz' }; const fams = TR.TRADE_FAMILIES.filter(f => !f.code); const errs = []; let n = 0, kept = 0;
    // a passing plan with a null door (and null rooms or blocks) once threw in keepWork
    const plan = TR.makeTradeTask(PR.seeded('fz-plan'), 'architect', 3, { family: 'ar_house' }); const pj = JSON.parse(right(plan)); pj.doors = [null, ...pj.doors];
    try { const g = TR.gradeTrade(plan, JSON.stringify(pj)); if (g.ok && g.work) { TR.keepWork(S, a, plan, g.work); kept++; } TR.keepWork(S, a, plan, { rooms: [null, { n: null }], doors: [null, {}] }); TR.keepWork(S, a, { ...plan, key: { ...plan.key, kind: 'layout' } }, { laptop: [null], phone: [null, 7] }); TR.keepWork(S, a, { ...plan, key: { ...plan.key, kind: 'frames' } }, { frames: [null, [null]] }); TR.keepWork(S, a, { ...plan, engine: 'melody' }, { notes: [null, 3] }); TR.keepWork(S, a, plan, null); } catch (e) { errs.push(`null door: ${e.message}`); }
    for (let i = 0; n < 2000; i++) {
      const f = fams[i % fams.length]; const t = TR.makeTradeTask(PR.seeded(`fz:${f.id}:${i}`), f.trade, 1 + (i % 5), { family: f.id, exam: f.exam }); n++;
      let ans; try { const base = JSON.parse(right(t)); ans = R() < 0.1 ? String(odd()) : JSON.stringify(mutate(base)); } catch { ans = String(odd()); }
      try { const g = TR.gradeTrade(t, ans); if (g.ok && g.work) { TR.keepWork(S, a, t, g.work); kept++; } if (g.drawing) TR.keepDrawing(S, a, t, g.drawing); TR.keepWork(S, a, t, mutate(g.work || {})); } catch (e) { errs.push(`${f.id}: ${e.message}`); }
    }
    try { TR.tradeView(S); for (const d of S.practice.tr.drawings.filter(x => x.kind === 'drawing')) TR.guessTask(PR.seeded('g'), d); } catch (e) { errs.push(`view: ${e.message}`); }
    check(`#1799-4: graders and keepers survive odd model output (a passing plan with a null door; null rooms, blocks, frames and notes; ${n} broken answers over every family): never a throw`, !errs.length && n >= 2000, `${[...new Set(errs)].slice(0, 4).join(' | ')} (kept ${kept})`); }
}
// ---------------------------------------------------------------- TRADES=off = 653920c exactly
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trades-off-'));
  const tar = spawnSync('git', ['archive', '--format=tar', '653920c', 'src', 'db', 'package.json'], { cwd: ROOT, maxBuffer: 1 << 28 });
  const x = tar.status === 0 ? spawnSync('tar', ['-x', '-f', '-'], { cwd: tmp, input: tar.stdout }) : { status: 1, stderr: tar.stderr };
  try { fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction'); } catch { /* none needed */ }
  // one scenario, run on the old tree and on this one with TRADES=off: officials, a designer, a sysadmin, an applicant
  // and a baker practise, are graded, and show their view and profile; Math.random and the clock are fixed
  const scen = `const dir = process.argv[2]; process.env.TRADES = process.argv[3] || 'off'; process.env.TRADES_BENCH_FIRST = 'off';
let seed = 7; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const T0 = 1798700000000; Date.now = () => T0;
const u = f => new URL('file:///' + dir.replace(/\\\\/g, '/') + '/src/' + f).href;
const SCH = await import(u('school.ts')); const PR = await import(u('practice.ts'));
const person = (id, extra = {}) => ({ id, name: id + ' Test', city: 'neura', status: 'free', wallet: 1000, origin: 'native', occupation: 'citizen', traits: { integrity: 0.6, wisdom: 0.6, diligence: 0.6, restraint: 0.5 }, bio: 'Baker in Neura City.', diary: [], practice: {}, quals: {}, record: [], joinedDay: 0, training: [], bonds: [], ...extra });
const S = { day: 40, foundedAt: T0 - 40 * 86400000, citizens: [person('cop', { office: 'police' }), person('pres', { office: 'president' }), person('des', { job: 'designer' }), person('sys', { job: 'sysadmin' }), person('app', { quals: { military: true } }), person('plain', { job: 'baker' })], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: { police: ['plain'] }, feed: {}, academy: { rooms: [] }, school: null };
const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { enabled: false, json: () => null } };
SCH.schoolState(S); S.school.carry = 12; SCH._practiceTick(ctx, T0); SCH._practiceTick(ctx, T0 + 60000); SCH._practiceTick(ctx, T0 + 120000);
const out = []; for (const a of S.citizens) for (let i = 0; i < 6; i++) { const L = SCH._startPractice(ctx, a, T0); out.push([a.id, L.system, L.user, L.task.subject, L.task.family, L.task.mode]); SCH._gradePractice(ctx, a, L, '{"steps":"x","answer":1}', null); }
const pend = SCH._pending().map(L => [L.agent, L.attempt, L.task.subject, L.task.family, L.user.slice(-200)]);
console.log(JSON.stringify({ out, pend, view: PR.practiceView(S), prof: S.citizens.map(a => PR.practiceOf(a)), pr: S.citizens.map(a => a.pr), cr: S.citizens.map(a => a.pr?.cr), state: S.practice }));`;
  const sf = path.join(tmp, 'scenario.mjs'); fs.writeFileSync(sf, scen);
  const run = (dir, mode = 'off') => spawnSync(process.execPath, [sf, dir, mode], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const oldR = x.status === 0 ? run(tmp) : null, newR = run(ROOT), onR = run(ROOT, 'on');
  check('the same scenario with trades on differs (it really reaches the officials, the designer, the sysadmin and the applicant)', onR.status === 0 && onR.stdout !== newR.stdout && /practising the work of the Police/.test(onR.stdout), onR.stderr.slice(-300));
  const same = oldR && oldR.status === 0 && newR.status === 0 && oldR.stdout.length > 1000 && oldR.stdout === newR.stdout;
  check('TRADES=off: the same scenario on the code of 653920c and on this code gives exactly the same practices, prompts, grades, view, profiles and state', same, oldR ? `${oldR.status}/${newR.status} ${oldR.stderr.slice(-300)} ${newR.stderr.slice(-300)} ${oldR.stdout.length}/${newR.stdout.length}` : `git archive or tar failed: ${String(x.stderr || '').slice(0, 200)}`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kept */ }
}
console.log(`\nsmoke:trades: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// ---------------------------------------------------------------- the 50 professions on the real local brain
// node scripts/smoke-trades.mjs --probe50 [--only a,b,c] [--per 4] [--show]: per trade `per` tasks at level 1, 3 at a
// time, in rounds of at most a minute (no new task after 30 s, every call ends before 58 s) with a minute's pause
// between rounds (all citizens share this brain); a wrong first answer gets one fix while the round has time
async function probe50() {
  const url = 'http://127.0.0.1:8091';
  try { const h = await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })).json(); if (h.status !== 'ok') throw new Error('not ready'); } catch (e) { console.log(`probe: llama-server not reachable (${e.message}); nothing asked`); return; }
  const oi = process.argv.indexOf('--only'); const only = oi > 0 ? process.argv[oi + 1].split(',') : TR.TRADE_IDS.slice(4);
  const pi = process.argv.indexOf('--per'); const per = Math.max(1, Math.min(8, Number(pi > 0 ? process.argv[pi + 1] : 4) || 4));
  const li = process.argv.indexOf('--level'); const LV = li > 0 ? Math.max(1, Math.min(5, Number(process.argv[li + 1]) || 1)) : 0; // 0 = each trade's starting level (each family's own with --fams)
  // --fams a,b,c: these families only, each at its own level (or --level), reported per family
  const fi = process.argv.indexOf('--fams'); const fams = fi > 0 ? process.argv[fi + 1].split(',').map(id => TR.TRADE_FAMILIES.find(f => f.id === id)).filter(Boolean) : null;
  const plan = []; if (fams) { for (const f of fams) for (let i = 0; i < per; i++) plan.push({ id: f.trade, fam: f.id, exam: !!f.exam, i, lv: LV || f.level }); }
  else for (const id of only) for (let i = 0; i < per; i++) plan.push({ id, i, lv: LV || TR.tradeStart(id) });
  if (process.argv.includes('--pause-first')) await new Promise(r => setTimeout(r, 60000)); // the pause after the last round of the run before
  const ask = async (system, user, json, end) => {
    const left = end - Date.now(); if (left < 3000) return null;
    const r = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(Math.min(left, 30000)),
      body: JSON.stringify({ model: 'qwen3:8b', stream: false, temperature: 0.4, max_tokens: 900, chat_template_kwargs: { enable_thinking: false }, lora: [{ id: 0, scale: 1 }], ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: `${system}\n\n${json ? 'Reply with the JSON object only, no other text, no code fence.' : 'Answer in exactly the form the task shows, with the whole code when code is asked.'}` }, { role: 'user', content: user }] }) });
    const j = await r.json(); return { text: String(j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), tokens: Number(j.usage?.completion_tokens) || 0 };
  };
  const grade = async (t, text) => (t.mode === 'fix' || t.mode === 'write' ? TR.gradeTrade(t, text, await runCheck(t.check, text)) : TR.gradeTrade(t, text));
  const one = async (p, end) => {
    const t = TR.makeTradeTask(PR.seeded(`p50:${p.fam || p.id}:${p.i}`), p.id, p.lv, { codeOk: true, clean: p.i % 2 === 0, ...(p.fam ? { family: p.fam, exam: p.exam } : {}) }); const json = t.format !== 'text';
    const system = `You are Ada Test, a citizen of Itera Nation, practising the work of the ${TR.TRADE_TITLE[p.id]} (level ${p.lv}). Think for yourself, write your steps first, and answer exactly in the format asked.`;
    const a1 = await ask(system, t.q, json, end); if (!a1) return { ...p, family: t.family, r: 'timeout' }; const g1 = await grade(t, a1.text);
    if (g1.ok) return { ...p, family: t.family, r: 'first', tok: a1.tokens, paired: t.paired, clean: t.clean };
    if (process.argv.includes('--show')) console.log(`--- ${t.family}${t.clean ? ' (clean)' : ''}: ${g1.why}\n${a1.text.slice(0, 300)}\n---`);
    const a2 = await ask(system, `${t.q}\n\nYour answer was checked: ${g1.why}.${g1.results ? `\n${TR.tradeFeedback(g1.results)}` : ''}\nWrite your steps again and answer in the same format.`, json, end);
    const g2 = a2 ? await grade(t, a2.text) : null;
    return { ...p, family: t.family, r: g2?.ok ? 'fixed' : a2 ? 'failed' : 'no_time_to_fix', tok: a1.tokens, paired: t.paired, clean: t.clean, accused: g1.accused, why: g1.why };
  };
  const rows = []; let k = 0, round = 0;
  while (k < plan.length) {
    round++; const r0 = Date.now(); const end = r0 + 58000;
    await Promise.all([0, 1, 2].map(async () => { while (k < plan.length && Date.now() - r0 < 30000) { const p = plan[k++]; rows.push(await one(p, end).catch(e => ({ ...p, r: 'error', why: e.message }))); } }));
    console.log(`  round ${round}: ${Math.round((Date.now() - r0) / 1000)} s, ${k}/${plan.length} tasks`);
    if (k < plan.length) await new Promise(r => setTimeout(r, 60000));
  }
  rows.filter(r => r.r === 'timeout').forEach(r => plan.push(r)); // (never asked: shown as such)
  console.log(`probe50 (general adapter scale 1, no thinking, 3 at a time, rounds <= 1 min, 1 min pause): ${rows.length} tasks`);
  if (fams) {
    for (const f of fams) { const xs = rows.filter(r => r.fam === f.id && r.r !== 'timeout'); const n1 = xs.filter(r => r.r === 'first').length; console.log(`  ${f.id.padEnd(16)} ${f.trade.padEnd(24)} L${xs[0]?.lv ?? '?'}${f.exam ? ' exam' : '     '} right first ${n1}/${xs.length}, fixed ${xs.filter(r => r.r === 'fixed').length}${xs.some(r => r.r !== 'first') ? `  | ${String(xs.find(r => r.r !== 'first').why || xs.find(r => r.r !== 'first').r).slice(0, 70)}` : ''}`); }
    return;
  }
  for (const id of only) {
    const xs = rows.filter(r => r.id === id && r.r !== 'timeout'); const f = xs.filter(r => r.r === 'first').length;
    console.log(`  ${id.padEnd(24)} L${xs[0]?.lv ?? '?'} right first ${f}/${xs.length} (${xs.length ? Math.round(100 * f / xs.length) : '-'}%), fixed ${xs.filter(r => r.r === 'fixed').length}, failed ${xs.filter(r => r.r === 'failed' || r.r === 'error').length}${xs.some(r => r.accused) ? `, clean accused ${xs.filter(r => r.accused).length}` : ''}${xs.filter(r => r.r !== 'first').length ? `  | ${xs.filter(r => r.r !== 'first').slice(0, 2).map(r => `${r.family}: ${String(r.why || r.r).slice(0, 70)}`).join(' | ')}` : ''}`);
  }
}
// ---------------------------------------------------------------- the probe (the real local brain, about a minute)
async function probe() {
  const url = 'http://127.0.0.1:8091'; const t0 = Date.now(); const LIMIT = 62000;
  try { const h = await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })).json(); if (h.status !== 'ok') throw new Error('not ready'); } catch (e) { console.log(`probe: llama-server not reachable (${e.message}); nothing asked`); return; }
  const oi = process.argv.indexOf('--only'); const only = oi > 0 ? process.argv[oi + 1].split(',') : TR.TRADE_IDS;
  const ti = process.argv.indexOf('--times'); const times = Math.max(1, Math.min(4, Number(ti > 0 ? process.argv[ti + 1] : 1) || 1));
  const li = process.argv.indexOf('--level'); const level = Math.max(1, Math.min(5, Number(li > 0 ? process.argv[li + 1] : 1) || 1));
  const plan = [];
  for (let n = 0; n < times; n++) for (const f of TR.TRADE_FAMILIES.filter(f => !f.exam && !f.code && f.level <= level && only.includes(f.trade) && (level === 1 ? f.level === 1 : f.level === level))) {
    if (f.paired) plan.push({ f, clean: true, n }, { f, clean: false, n }); else plan.push({ f, n });
  }
  const ask = async (system, user, json) => {
    const left = LIMIT - (Date.now() - t0); if (left < 4000) return null;
    const r = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(Math.min(left, 50000)),
      body: JSON.stringify({ model: 'qwen3:8b', stream: false, temperature: 0.4, max_tokens: 900, chat_template_kwargs: { enable_thinking: false }, lora: [{ id: 0, scale: 1 }], ...(json ? { response_format: { type: 'json_object' } } : {}), messages: [{ role: 'system', content: `${system}\n\nReply with the JSON object only, no other text, no code fence.` }, { role: 'user', content: user }] }) });
    const j = await r.json(); return { text: String(j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), tokens: Number(j.usage?.completion_tokens) || 0 };
  };
  const rows = []; let k = 0;
  const one = async (p, i) => {
    const t = TR.makeTradeTask(PR.seeded(`probe-${p.f.id}-${p.n}-${i}`), p.f.trade, level, { family: p.f.id, clean: p.clean });
    const system = `You are Ada Test, a citizen of Itera Nation, practising the work of the ${TR.TRADE_TITLE[p.f.trade]} (level ${level}). Think for yourself, write your steps first, and answer exactly in the format asked.`;
    const a1 = await ask(system, t.q, true); if (!a1) return null; const g1 = TR.gradeTrade(t, a1.text);
    if (g1.ok) return { id: p.f.id, clean: p.clean, r: 'first', tok: [a1.tokens] };
    if (process.argv.includes('--show')) console.log(`--- ${p.f.id}${t.clean ? ' (clean)' : ''}: ${g1.why}\n${a1.text.slice(0, 400)}\n---`);
    const a2 = await ask(system, `${t.q}\n\nYour answer was checked: ${g1.why}.\nWrite your steps again and answer in the same format.`, true);
    if (!a2) return { id: p.f.id, clean: p.clean, r: 'failed', tok: [a1.tokens], accused: g1.accused, why: g1.why };
    const g2 = TR.gradeTrade(t, a2.text); return { id: p.f.id, clean: p.clean, r: g2.ok ? 'fixed' : 'failed', tok: [a1.tokens, a2.tokens], accused: g1.accused, why: g2.ok ? '' : g2.why };
  };
  await Promise.all([0, 1, 2].map(async () => { while (k < plan.length && Date.now() - t0 < LIMIT) { const i = k++; const r = await one(plan[i], i).catch(e => ({ id: plan[i].f.id, r: 'error', why: e.message, tok: [] })); if (r) rows.push(r); } }));
  console.log(`probe trades level ${level} (general adapter scale 1, no thinking, 3 at a time), ${Math.round((Date.now() - t0) / 1000)} s: ${rows.length} of ${plan.length} tasks`);
  const g = new Map(); for (const r of rows) { const key = `${r.id}${r.clean ? ' clean' : r.clean === false ? ' guilty' : ''}`; const x = g.get(key) || { first: 0, fixed: 0, failed: 0, n: 0, acc: 0 }; x.n++; x[r.r === 'error' ? 'failed' : r.r]++; if (r.accused) x.acc++; g.set(key, x); }
  for (const [key, x] of [...g].sort()) console.log(`  ${key.padEnd(24)} first ${x.first}/${x.n}, after the fix ${x.fixed}, failed ${x.failed}${x.acc ? `, accused ${x.acc}` : ''}`);
  const by = tr => rows.filter(r => TR.TRADE_FAMILIES.find(f => f.id === r.id)?.trade === tr); const share = xs => (xs.length ? Math.round(100 * xs.filter(r => r.r === 'first').length / xs.length) : null);
  console.log(`  right first: ${TR.TRADE_IDS.map(t => `${t} ${share(by(t))}%`).join(', ')}; clean right first ${share(rows.filter(r => r.clean))}%; tokens per answer ${Math.round(rows.flatMap(r => r.tok).reduce((a, b) => a + b, 0) / Math.max(1, rows.flatMap(r => r.tok).length))}`);
}
