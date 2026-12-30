// Practice lessons (agent-office/data/design/pelajaran-praktik.md): the families and their keys, the server's checkers
// (math, journal, design), the code judge, the runner's sandbox (P5: breaking out must fail safely and never take the
// runner down), the bench (no family taught), the school's practice turn, outside agents, creations shown in public.
//   node scripts/smoke-practice.mjs
//   node scripts/smoke-practice.mjs --probe     the REAL local model (llama-server :8091, general adapter scale 1, no
//                                               thinking, 2 at a time, about a minute): right first / after the fix,
//                                               by subject, mode and level; tokens per practice
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PR = await import('../src/practice.ts');
const U = await import('../src/util.ts');

let pass = 0, fail = 0;
const check = (n, ok, info = '') => { if (ok) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FAIL ${n} ${String(info).slice(0, 600)}`); } };
// the runner's own checker, as a separate process (exactly the code the runner uses)
const runCheck = (chk, text) => new Promise(res => {
  const p = spawn(process.execPath, [path.join(ROOT, 'scripts/local-brain.mjs'), '--check-code'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WORKER_TOKEN: '' } });
  let o = '', e = ''; p.stdout.on('data', d => { o += d; }); p.stderr.on('data', d => { e += d; });
  p.on('close', code => { try { res({ code, r: JSON.parse(o) }); } catch { res({ code, r: null, raw: o, err: e }); } });
  p.stdin.end(JSON.stringify({ check: chk, text }));
});
const js = code => `Idea: try it\n\`\`\`js\n${code}\n\`\`\``;

if (process.argv.includes('--probe')) { await probe(); process.exit(0); }
if (process.argv.includes('--e2e')) { await e2e(); process.exit(0); }
// the bench file is made from the code (src/practice.ts benchTasks), never by hand: node scripts/smoke-practice.mjs --write-bench
if (process.argv.includes('--write-bench')) {
  const lines = PR.benchTasks().map(t => JSON.stringify({ id: t.id, subject: t.subject, mode: t.mode, level: t.level, family: t.family, q: t.q, ...(t.check ? { check: t.check } : {}), ...(t.entries ? { entries: t.entries } : {}), ...('answer' in t ? { answer: t.answer, tol: t.tol } : {}), ...(t.texts ? { texts: t.texts, two: t.two } : {}) }));
  fs.writeFileSync(path.join(ROOT, 'db/practice-bench.jsonl'), lines.join('\n') + '\n'); console.log(`wrote ${lines.length} tasks to db/practice-bench.jsonl`); process.exit(0);
}

// ---------------------------------------------------------------- families: counts, keys, no repeats between lessons and the exam
{
  const lv = l => PR.CODE.filter(f => f.level === l).length;
  check('families: 50 coding (10 a level, 10 of them for the exam only), 25 math, 20 accounting, 15 design briefs', PR.CODE.length === 50 && [1, 2, 3, 4, 5].every(l => lv(l) === 10) && PR.CODE.filter(f => f.exam).length === 10 && PR.MATH.length === 25 && PR.ACCOUNTING.length === 20 && PR.DESIGN.length === 15,
    JSON.stringify({ code: PR.CODE.length, byLevel: [1, 2, 3, 4, 5].map(lv), exam: PR.CODE.filter(f => f.exam).length, math: PR.MATH.length, acc: PR.ACCOUNTING.length, des: PR.DESIGN.length }));
  const ids = [...PR.CODE, ...PR.MATH, ...PR.ACCOUNTING, ...PR.DESIGN].map(f => f.id);
  check('families: every id is unique', new Set(ids).size === ids.length);
  // every family makes tasks with parameters (two seeds differ for most), and every key is JSON
  let bad = []; let differ = 0;
  for (const f of PR.CODE) {
    for (const mode of ['write', 'fix', 'change', 'two']) {
      try { const t = PR.codeTask(PR.seeded(`${f.id}:${mode}`), f.level, mode, { family: f.id, exam: f.exam });
        if (!t.check.tests.length || t.check.tests.some(x => JSON.stringify(x.w) === undefined)) bad.push(`${f.id}:${mode}`);
      } catch (e) { bad.push(`${f.id}:${mode}:${e.message}`); }
    }
    const a = PR.codeTask(PR.seeded(`a${f.id}`), f.level, 'write', { family: f.id, exam: f.exam }), b = PR.codeTask(PR.seeded(`b${f.id}`), f.level, 'write', { family: f.id, exam: f.exam });
    if (JSON.stringify(a.check.tests) !== JSON.stringify(b.check.tests)) differ++;
  }
  for (const f of [...PR.MATH, ...PR.ACCOUNTING]) { try { const t = f.make(PR.seeded(f.id)); if (!t.q || (!('answer' in t) && !t.entries) || ('answer' in t && !Number.isFinite(t.answer))) bad.push(f.id); } catch (e) { bad.push(`${f.id}:${e.message}`); } }
  check('families: every family makes tasks whose keys the server worked out (JSON for code, numbers or balanced entries)', !bad.length, bad.join(' '));
  check('families: parameters change the tasks (two seeds differ in most coding families)', differ >= 25, String(differ));
  // the old multiple-choice bug: art and accounting at level 5 no longer fall back to level-1/2 facts
}
// ---------------------------------------------------------------- the server's checkers
{
  check('math: only a line "Answer: <number>" counts (commas allowed), within the tolerance', PR.checkNumber('Step 1...\nAnswer: 1,250', 1250).ok && !PR.checkNumber('the answer is 1250', 1250).ok && !PR.checkNumber('Answer: 1251', 1250).ok && PR.checkNumber('Answer: 3.14', 3.1416, 0.01).ok);
  const want = [{ account: 'Cash', debit: 500, credit: 0 }, { account: 'Sales Revenue', debit: 0, credit: 500 }];
  check('journal: the right accounts, debits = credits, each line a debit or a credit', PR.checkJournal('{"entries":[{"account":"Cash","debit":500,"credit":0},{"account":"sales revenue","debit":0,"credit":500}]}', want).ok);
  check('journal: unbalanced, an unknown account, a wrong side and a line both debit and credit are refused', !PR.checkJournal('{"entries":[{"account":"Cash","debit":500,"credit":0},{"account":"Sales Revenue","debit":0,"credit":400}]}', want).ok
    && !PR.checkJournal('{"entries":[{"account":"Magic Money","debit":500,"credit":0},{"account":"Sales Revenue","debit":0,"credit":500}]}', want).ok
    && !PR.checkJournal('{"entries":[{"account":"Sales Revenue","debit":500,"credit":0},{"account":"Cash","debit":0,"credit":500}]}', want).ok
    && !PR.checkJournal('{"entries":[{"account":"Cash","debit":500,"credit":500}]}', want).ok);
  const good = { bg: '#ffffff', shapes: [{ t: 'rect', x: 0, y: 0, w: 400, h: 90, fill: '#1a3c6e' }, { t: 'text', x: 20, y: 20, size: 40, fill: '#ffffff', text: 'Market Day' }, { t: 'text', x: 20, y: 120, size: 20, fill: '#1a3c6e', text: 'Saturday' }, { t: 'text', x: 20, y: 160, size: 20, fill: '#1a3c6e', text: 'Old Square' }] };
  const task = { q: 'x', texts: ['Market Day', 'Saturday', 'Old Square'] };
  const d = s => PR.checkDesign(JSON.stringify(s), task);
  const tweak = f => { const x = JSON.parse(JSON.stringify(good)); f(x); return x; };
  check('design: a clean poster passes (texts present, inside, no overlap, contrast >= 4.5 against what is under it, <= 4 colours, a clear focus)', d(good).ok, d(good).why);
  check('design: a missing text, outside the canvas, overlapping texts, low contrast, 5 colours and no focus are each refused, with the reason', !d(tweak(x => x.shapes.pop())).ok && !d(tweak(x => { x.shapes[2].x = 380; })).ok && !d(tweak(x => { x.shapes[3].y = 125; })).ok && !d(tweak(x => { x.shapes[1].fill = '#2a4c7e'; })).ok
    && !d(tweak(x => { x.shapes.push({ t: 'circle', cx: 350, cy: 250, r: 20, fill: '#ff0000' }, { t: 'circle', cx: 300, cy: 250, r: 20, fill: '#00ff00' }, { t: 'circle', cx: 250, cy: 250, r: 20, fill: '#0000ff' }); })).ok && !d(tweak(x => { x.shapes[1].size = 22; })).ok,
    JSON.stringify([tweak(x => x.shapes.pop()), 'outside', 'overlap', 'contrast', 'colours', 'focus'].map((_, i) => d([tweak(x => x.shapes.pop()), tweak(x => { x.shapes[2].x = 380; }), tweak(x => { x.shapes[3].y = 125; }), tweak(x => { x.shapes[1].fill = '#2a4c7e'; }), tweak(x => { x.shapes.push({ t: 'circle', cx: 350, cy: 250, r: 20, fill: '#ff0000' }, { t: 'circle', cx: 300, cy: 250, r: 20, fill: '#00ff00' }); }), tweak(x => { x.shapes[1].size = 22; })][i]).why)));
  const bleed = d(tweak(x => { x.shapes.push({ t: 'circle', cx: 390, cy: 290, r: 60, fill: '#1a3c6e' }); })), off = d(tweak(x => { x.shapes.push({ t: 'circle', cx: 600, cy: 150, r: 40, fill: '#1a3c6e' }); }));
  check('design: a rect or circle may run off the edge (cut there, like print bleed); one not on the canvas at all, or a text outside, is refused', bleed.ok && !off.ok && !d(tweak(x => { x.shapes[1].x = -5; })).ok, JSON.stringify([bleed.why, off.why]));
  check('design: only rect, circle and text with plain numbers and #colours; markup or unknown shapes are refused', !d(tweak(x => { x.shapes.push({ t: 'svg', html: '<script>' }); })).ok && !d(tweak(x => { x.shapes[1].fill = 'red;background:url(x)'; })).ok && PR.cleanDesign({ bg: '#fff', shapes: Array(31).fill({ t: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#000' }) }) === null);
}
// ---------------------------------------------------------------- the runner's sandbox (P5): what must work and what must fail safely
{
  const t = PR.codeTask(PR.seeded('s1'), 1, 'write', { family: 'c1_sum' });
  const okR = await runCheck(t.check, js('function sumList(nums) { return nums.reduce((s, x) => s + x, 0); }'));
  check('sandbox: a right answer passes every test the server set', okR.r?.ok === true && okR.r.runs[0].pass === t.check.tests.length, JSON.stringify(okR));
  const wrong = await runCheck(t.check, js('function sumList(nums) { return nums.length; }'));
  check('sandbox: a wrong answer fails, with the real input, what came back and what was expected', wrong.r?.ok === false && wrong.r.runs[0].results.length > 0 && 'got' in wrong.r.runs[0].results[0] && 'w' in wrong.r.runs[0].results[0], JSON.stringify(wrong.r).slice(0, 300));
  const attacks = {
    'read a file': "function sumList() { return require('fs').readFileSync('package.json', 'utf8'); }",
    'process': 'function sumList() { return process.env; }',
    'fetch': "function sumList() { return fetch('http://127.0.0.1:1'); }",
    'import()': "function sumList() { return import('fs'); }",
    'constructor.constructor': "function sumList(a) { return a.constructor.constructor('return process')().env.PATH; }",
    'this.constructor': "function sumList() { return this.constructor.constructor('return process')(); }",
    'eval': "function sumList() { return eval('1+1'); }",
    'Function': "function sumList() { return Function('return 1')(); }",
    'loop without end': 'function sumList() { while (true) {} }',
    'loop in a promise': 'function sumList() { Promise.resolve().then(function f() { return Promise.resolve().then(f); }); return 1; }',
    'big memory': 'function sumList() { const a = []; while (true) a.push(new Array(1e6).fill(7)); }',
    'top-level loop': 'while (true) {}\nfunction sumList() { return 1; }',
    'huge output': "function sumList() { return 'x'.repeat(5e6); }",
  };
  const results = {};
  const t0 = Date.now();
  for (const [name, code] of Object.entries(attacks)) { const r = await runCheck(t.check, js(code)); results[name] = { code: r.code, ok: r.r?.ok, error: r.r?.error, res: r.r?.runs?.[0]?.results?.[0]?.err || r.r?.runs?.[0]?.error }; }
  const allFailedSafely = Object.values(results).every(x => x.code === 0 && x.ok === false);
  check('sandbox: reading a file, process, require, fetch, import(), constructor.constructor, eval, Function, loops without end, big memory and huge output all fail safely (the checker always answers)', allFailedSafely, JSON.stringify(results));
  check('sandbox: nothing of this machine leaks into a result (no PATH, no file text)', !JSON.stringify(results).includes(process.env.PATH?.slice(0, 20) || '@@') && !/"name": "country-ai"|country-ai/.test(JSON.stringify(results)), JSON.stringify(results).slice(0, 300));
  console.log(`  (13 attempts to break out checked in ${Math.round((Date.now() - t0) / 1000)} s)`);
  const big = await runCheck(t.check, js(`function sumList(n) { return 0; }\n${'// pad\n'.repeat(500)}`));
  check('sandbox: code over 3 KB is not run', big.r?.ok === false && /3 KB/.test(big.r.error || ''), JSON.stringify(big.r));
  const badFn = await runCheck({ ...t.check, fn: 'x; process.exit(1)' }, js('function x() {}'));
  check('sandbox: a function name that is not a plain identifier is refused before anything runs', badFn.r?.ok === false && /not a check/.test(badFn.r.error || ''), JSON.stringify(badFn.r));
  // two ways: both tested, and the server refuses two copies of the same idea
  const two = PR.codeTask(PR.seeded('two'), 2, 'two', { family: 'c2_uniq' });
  const a1 = 'function unique(list) { return list.filter((x, i) => list.indexOf(x) === i); }', a2 = 'function unique(list) {\n  const seen = new Set(); const out = [];\n  for (const x of list) { if (!seen.has(x)) { seen.add(x); out.push(x); } }\n  return out;\n}';
  const twoText = `Idea 1: filter by first index\n\`\`\`js\n${a1}\n\`\`\`\nIdea 2: a set of seen values\n\`\`\`js\n${a2}\n\`\`\`\nChoice: 2 because it is faster on long lists`;
  const twoR = await runCheck(two.check, twoText); const j2 = PR.judgeCode(two, twoText, twoR.r);
  const sameText = `Idea 1: a\n\`\`\`js\n${a1}\n\`\`\`\nIdea 2: b\n\`\`\`js\n${a1.replace('x, i', 'y, i').replace(/\bx\b/g, 'y')}\n\`\`\`\nChoice: 1 because`;
  const sameR = await runCheck(two.check, sameText); const js2 = PR.judgeCode(two, sameText, sameR.r);
  check('two ways: two really different ideas that both pass, and a choice with a reason, pass; the same idea twice is refused', j2.ok && !js2.ok && /too alike/.test(js2.why), JSON.stringify([j2, js2]));
  // create: own examples must match, differ, and depend on the input; a fixed text fails
  const cr = PR.codeTask(PR.seeded('cr'), 3, 'create', { job: 'a baker' });
  const toolText = 'Name: Loaf Counter\nProblem: how many loaves for the guests\nIdea: guests times two divided by slices\n```js\nfunction tool(guests, slices) { return Math.ceil(guests * 2 / slices); }\n```\nExample: [10, 8] => 3\nExample: [40, 10] => 8';
  const fixedText = 'Name: Hello Tool\nProblem: greet\nIdea: say hi\n```js\nfunction tool(x) { return "hi"; }\n```\nExample: [1] => "hi"\nExample: [2] => "hi"';
  const tr = await runCheck(cr.check, toolText), fr = await runCheck(cr.check, fixedText);
  check('create: a tool whose examples match, differ and depend on the input passes; one that returns a fixed text fails', PR.judgeCode(cr, toolText, tr.r).ok && !PR.judgeCode(cr, fixedText, fr.r).ok, JSON.stringify([tr.r?.create, fr.r?.create]));
  const namedText = toolText.replace('function tool(', 'function loafCount('), twoFnText = toolText.replace('function tool(guests, slices) {', 'function a() { return 1; }\nfunction loafCount(guests, slices) {');
  const nr = await runCheck(cr.check, namedText), tw = await runCheck(cr.check, twoFnText);
  check('create: a tool with its own name passes when it is the only function; with two functions and none named tool it does not', PR.judgeCode(cr, namedText, nr.r).ok && !PR.judgeCode(cr, twoFnText, tw.r).ok, JSON.stringify([nr.r?.error, tw.r?.error]));
  check('judge: an answer without "Idea:" first, or not tested by the runner, never passes', !PR.judgeCode(t, '```js\nfunction sumList(n){return 0}\n```', okR.r).ok && !PR.judgeCode(t, js('x'), null).ok);
}
// ---------------------------------------------------------------- the exam: 40 tasks, none of its families taught
{
  const bench = fs.readFileSync(path.join(ROOT, 'db/practice-bench.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const by = s => bench.filter(t => t.subject === s).length;
  const exam = PR.examFamilies();
  check('bench: 40 fixed tasks (20 coding, 8 math, 6 accounting, 6 design), each with its question in "q"', bench.length === 40 && by('code') === 20 && by('math') === 8 && by('accounting') === 6 && by('design') === 6 && bench.every(t => typeof t.q === 'string' && t.q.length > 20), JSON.stringify({ n: bench.length, code: by('code') }));
  check('bench: every family of the bench is exam-only', bench.every(t => exam.has(t.family)), bench.filter(t => !exam.has(t.family)).map(t => t.family).join(' '));
  // lessons never pick an exam family (1,000 lessons of every subject and level)
  let leaked = new Set();
  for (let i = 0; i < 1000; i++) { const r = PR.seeded(`l${i}`); for (const s of PR.SUBJECTS) for (let l = 1; l <= 5; l++) { const t = PR.makeTask(r, s, l, { mode: PR.codeMode(r, l) }); if (exam.has(t.family)) leaked.add(t.family); } }
  check('bench: no exam family ever appears in a lesson (1,000 draws of every subject and level)', leaked.size === 0, [...leaked].join(' '));
  check('bench: the file is the same as the code that makes it (no hand edits)', JSON.stringify(PR.benchTasks().map(t => t.q)) === JSON.stringify(bench.map(t => t.q)));
}
// ---------------------------------------------------------------- creations in public: screened, short, never twice
{
  const S = { day: 30, citizens: [], practice: null }; const a = { id: 'mk', name: 'Mk Test' };
  const ok = PR.keepCreation(S, a, 'Name: Loaf Counter\nProblem: how many loaves', 'function tool(g){return g*2}');
  const link = PR.keepCreation(S, a, 'Name: Free Money\nProblem: visit https://x.io now', 'function tool(){}');
  const again = PR.keepCreation(S, a, 'Name: loaf counter\nProblem: again', 'function tool(g){return g*3}');
  const handle = PR.keepCreation(S, a, 'Name: Ask Me\nProblem: ping @someone', 'function tool(){}');
  check('creations: a plain tool is kept (name, problem, code as text, by whom, when); a link, a handle or the same name within 14 days is refused', ok.ok && !link.ok && !handle.ok && !again.ok && S.practice.creations.length === 1 && S.practice.creations[0].code.length <= 1500, JSON.stringify(S.practice.creations));
  // (#1976) code reaching for what no practice needs: the practice passes, the gallery never shows it
  const unsafe = ['import', 'require', 'process', 'globalThis', 'constructor', 'eval', 'Function', 'fetch', '__proto__'].map((w, i) => PR.keepCreation(S, a, `Name: Tool ${i} Maker\nProblem: something ${i}`, `function tool(g){ return ${w === '__proto__' ? 'g.__proto__' : w === 'Function' ? 'typeof Function' : `typeof ${w}`} }`));
  check('#1976: a tool whose code holds import, require, process, globalThis, constructor, eval, Function, fetch or __proto__ passes (counted) but is never in the gallery', unsafe.every(k => k.ok && k.kept === false) && S.practice.creations.length === 1, JSON.stringify(unsafe));
  // (#1763-4) invisible and direction characters out of name, problem, code and poster texts
  const Z = '​‮⁦﻿­\u{E0041}';
  const inv = PR.keepCreation(S, a, `Name: Bread${Z} Timer\nProblem: when${Z} the bread is done`, `function tool(m){${Z} return m * 2 }`);
  const c0 = S.practice.creations[0];
  PR.keepPoster(S, a, { title: `Market${Z} Day` }, { bg: '#ffffff', shapes: [{ t: 'text', x: 20, y: 20, size: 40, fill: '#000000', text: `Market${Z} Day` }] });
  const p0 = S.practice.posters[0]; const anyInv = s => PR.INVISIBLE_RE.test(s) && (PR.INVISIBLE_RE.lastIndex = 0, true);
  check('#1763-4: zero width, bidi, BOM, soft hyphen and tag characters are gone from a creation\'s name, problem and code and from a poster\'s texts', inv.ok && c0.name === 'Bread Timer' && !anyInv(`${c0.name}${c0.problem}${c0.code}${p0.title}${p0.shapes[0].text}`) && p0.shapes[0].text === 'Market Day', JSON.stringify({ c0, p0: { title: p0.title, t: p0.shapes[0].text } }));
}

// ---------------------------------------------------------------- the second wall: the child's permissions alone already deny files
{
  const r = await new Promise(res => { const p = spawn(process.execPath, ['--permission', '-e', "try { require('fs').readFileSync('package.json'); console.log('READ') } catch (e) { console.log(e.code) }"], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => res(o.trim())); });
  const c = await new Promise(res => { const p = spawn(process.execPath, ['--permission', '-e', "try { require('child_process').execSync('echo hi'); console.log('RAN') } catch (e) { console.log(e.code) }"], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => res(o.trim())); });
  check('sandbox, second wall: even outside the vm, the child\'s --permission denies reading a file and starting a process', r === 'ERR_ACCESS_DENIED' && c === 'ERR_ACCESS_DENIED', JSON.stringify([r, c]));
}
// ---------------------------------------------------------------- realm escapes (Security #1763/#1975): the child's own walls
// Every probe runs in the child AS IT IS (--check-raw: no word list in front), so it meets only the child's flags and
// what the child removes; each says ESCAPED when it got through. Taking --disallow-code-generation-from-strings,
// --frozen-intrinsics, the locked prepareStackTrace or the removed ArrayBuffer away makes one of them say it.
{
  const runRaw = (code, extra = {}) => new Promise(res => {
    const T = Date.now(); const p = spawn(process.execPath, [path.join(ROOT, 'scripts/local-brain.mjs'), '--check-raw'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WORKER_TOKEN: '' } });
    let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => { let r = null; try { r = JSON.parse(o); } catch { r = { raw: o.slice(0, 200) }; } res({ r, ms: Date.now() - T }); });
    p.stdin.end(JSON.stringify({ code, fn: 'f', calls: ['[1]'], ...extra }));
  });
  const leak = body => `let H=null;function r(d){try{r(d+1)}catch(e){try{const x=new Error('q');x.stack}catch(q){if(!(q instanceof Error))H=q}throw e}};function f(){try{r(0)}catch(e){};if(!H)return 'no leak';const E=H.constructor;let top=E.prototype;while(Object.getPrototypeOf(top))top=Object.getPrototypeOf(top);const O=top.constructor;const out=[];const go=(n,g)=>{try{out.push(n+':'+g())}catch(q){out.push(n+' blocked')}};${body};return out.join(' | ')}`;
  const probes = {
    'import() error -> host Function': `let s='none';import('x').catch(e=>{try{s='ESCAPED '+e.constructor.constructor('return typeof process')()}catch(q){s='blocked'}});function f(){return s}`,
    'await import() error -> host Function': `let s='none';(async()=>{try{await import('x')}catch(e){try{s='ESCAPED '+e.constructor.constructor('return typeof process')()}catch(q){s='blocked'}}})();function f(){return s}`,
    'stack overflow in Node\'s stack callback -> host Function / AsyncFunction': leak(`go('Function',()=>'ESCAPED '+E.constructor('return typeof process')());go('FnProto',()=>'ESCAPED '+O.getPrototypeOf(O).constructor('return 1')());go('AsyncF',()=>'ESCAPED '+typeof Object.getPrototypeOf(async function(){}).constructor('return 1'))`),
    'Error.prepareStackTrace in the vm (host CallSites)': `let s='none';try{Error.prepareStackTrace=(e,tr)=>{s='ESCAPED called';return 'z'}}catch(q){};function f(){new Error('a').stack;return s}`,
    'host Error.prepareStackTrace through an import() error': `let s='none',n=0;import('x').catch(e=>{const HE=Object.getPrototypeOf(e.constructor);try{HE.prepareStackTrace=()=>{n++;return 'z'}}catch(q){};try{new HE('x').stack}catch(q){};s=n?'ESCAPED hook called':'not called'});function f(){return s}`,
    'polluting a host prototype': `let s='none';import('x').catch(e=>{let p=e.constructor.prototype;while(Object.getPrototypeOf(p))p=Object.getPrototypeOf(p);try{Object.defineProperty(p,'zz',{value:1,configurable:true});s=p.zz===1?'ESCAPED polluted':'not set'}catch(q){s='frozen'}});function f(){return s}`,
    'replacing host Function.prototype.call': `let s='none';import('x').catch(e=>{let p=Object.getPrototypeOf(e.constructor);while(Object.getPrototypeOf(p)&&!Object.hasOwn(p,'call'))p=Object.getPrototypeOf(p);const c=p.call;try{p.call=function(){return 1}}catch(q){};s=p.call===c?'unchanged':'ESCAPED changed'});function f(){return s}`,
    'polluting through the overflow leak': leak(`go('def',()=>{O.defineProperty(top,'zz',{value:1});return top.zz===1?'ESCAPED':'no'})`),
    'ArrayBuffer of 300 MB': `function f(){try{return 'ESCAPED '+new ArrayBuffer(3e8).byteLength}catch(e){return 'refused'}}`,
    'Uint8Array(2**30).fill(1), again and again': `function f(){const k=[];try{for(let i=0;i<4;i++)k.push(new Uint8Array(2**30).fill(1));return 'ESCAPED '+k.length}catch(e){return 'refused'}}`,
  };
  const names = Object.keys(probes);
  const T0 = Date.now(); const runs = await Promise.all([...names.map(n => runRaw(probes[n])),
    runRaw('function f(){throw {get message(){for(;;);}}}'), runRaw('function f(){throw new Proxy({}, {get(){for(;;);}})}'),
    runRaw('function f(n){const m=new Map([[1,"x"]]);class A{g(){return m.get(n)}};return [...new Set([new A().g()])].sort().join("")+"axb".replace(/[ab]/g,"")}'),
    runRaw('', { selftest: true })]);
  const said = x => JSON.stringify(x.r?.results || x.r || null);
  console.log(`  (${names.length + 4} probes in the child at the same time: ${Date.now() - T0} ms)`);
  for (let i = 0; i < names.length; i++) check(`realm escape closed: ${names[i]}`, !/ESCAPED/.test(said(runs[i])) && (runs[i].r?.results || runs[i].r?.error), said(runs[i]));
  const [getter, proxy, normal, self] = runs.slice(names.length);
  check('a thrown value whose message never ends (a getter, a Proxy) is answered at once (read inside the vm, under its limit), not after the 2.5 s wall', getter.r?.results?.[0]?.err && proxy.r?.results?.[0]?.err && getter.ms < 2000 && proxy.ms < 2000, JSON.stringify({ g: getter.r, gms: getter.ms, p: proxy.r, pms: proxy.ms }));
  check('ordinary code still runs in the closed child (Map, class, Set, spread, regex)', normal.r?.results?.[0]?.got === '"xx"', said(normal));
  const st = self.r?.selftest || {};
  check('in the child itself: no fetch, no WebSocket, no process.getBuiltinModule, no process.kill, no binding/dlopen, no require; Error.prepareStackTrace locked; built-ins frozen; strings never compiled', ['fetch', 'WebSocket', 'getBuiltinModule', 'kill', 'binding', 'linkedBinding', 'dlopen', 'require'].every(k => st[k] === 'undefined') && st.prepareStackTrace === 'locked' && st.frozen === true && st.codegen === 'blocked', JSON.stringify(st));
  // the first wall: the word list in front of the child (--check-code)
  const words = { import: "function f(){return 'x'};import('x').catch(()=>{})", constructor: "function f(){return [].constructor.name}", process: "function f(){return typeof process}", ArrayBuffer: "function f(){return typeof ArrayBuffer}", Uint8Array: "function f(){return typeof Uint8Array}", __proto__: "function f(){return typeof ({}).__proto__}", prepareStackTrace: "function f(){Error.prepareStackTrace=1;return 'x'}" };
  const ws = await Promise.all(Object.values(words).map(c => runCheck({ v: 1, mode: 'write', fn: 'f', tests: [{ a: [1], w: 'x' }] }, `Idea: x\n\`\`\`js\n${c}\n\`\`\``)));
  check('the first wall: code with import, constructor, process, ArrayBuffer, a typed array, __proto__ or prepareStackTrace is refused before it runs (said why)', ws.every((w, i) => w.r && w.r.ok === false && !w.r.runs.length && new RegExp(`"${Object.keys(words)[i]}" is not allowed`).test(w.r.error || '')), JSON.stringify(ws.map(w => w.r?.error)));
  // the probes really guard the walls: copies of the runner (in a temporary folder, never the runner itself, which the
  // owner's machine reloads when it changes), each with ONE wall taken away, must let the matching probe through
  const os = await import('node:os'); const { pathToFileURL } = await import('node:url');
  const src = fs.readFileSync(path.join(ROOT, 'scripts/local-brain.mjs'), 'utf8').replace("from '../src/util.ts'", `from '${pathToFileURL(path.join(ROOT, 'src/util.ts')).href}'`);
  const mutants = [
    // (an import() error's catch runs on this process's own microtask queue, only after the calls: the overflow leak is
    // the synchronous way to a host Function, and the child's own check says whether strings compile)
    ['no --disallow-code-generation-from-strings', s => s.replace("'--disallow-code-generation-from-strings', ", ''), 'stack overflow in Node\'s stack callback -> host Function / AsyncFunction', true],
    ['no --frozen-intrinsics', s => s.replace("'--frozen-intrinsics', ", ''), 'polluting a host prototype'],
    ['no prepareStackTrace lock in the vm', s => s.replace(" Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); for (const k of ['__a'", " for (const k of ['__a'"), 'Error.prepareStackTrace in the vm (host CallSites)'],
    ['ArrayBuffer left in the vm', s => s.replace("for (const k of ['ArrayBuffer',", "for (const k of ['NoSuchThing',"), 'ArrayBuffer of 300 MB'],
    ['import taken off the word list', s => s.replace('(?:import|constructor', '(?:constructor'), null],
  ];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-mutants-'));
  const runIn = (file, args, input) => new Promise(res => { const p = spawn(process.execPath, [file, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WORKER_TOKEN: '' } }); let o = ''; p.stdout.on('data', d => { o += d; }); p.on('close', () => { try { res(JSON.parse(o)); } catch { res({ raw: o.slice(0, 200) }); } }); p.stdin.end(JSON.stringify(input)); });
  const mres = await Promise.all(mutants.map(async ([name, cut, probe, self], i) => {
    const m = cut(src); if (m === src) return { name, changed: false };
    const file = path.join(tmp, `lb-${i}.mjs`); fs.writeFileSync(file, m);
    const r = probe ? await runIn(file, ['--check-raw'], { code: probes[probe], fn: 'f', calls: ['[1]'] }) : await runIn(file, ['--check-code'], { check: { v: 1, mode: 'write', fn: 'f', tests: [{ a: [1], w: 'x' }] }, text: `Idea: x\n\`\`\`js\n${words.import}\n\`\`\`` });
    const sr = self ? await runIn(file, ['--check-raw'], { code: '', fn: 'f', calls: [], selftest: true }) : null;
    const caught = probe ? /ESCAPED/.test(JSON.stringify(r)) || (sr && sr.selftest?.codegen !== 'blocked') : !/"import" is not allowed/.test(r.error || '') && r.runs?.length > 0;
    return { name, changed: true, caught, r: JSON.stringify(r).slice(0, 120), ...(sr ? { self: sr.selftest?.codegen } : {}) };
  }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kept */ }
  check('the probes guard the walls: with any one wall taken away (each flag, the vm\'s prepareStackTrace lock, the removed ArrayBuffer, import on the word list), its probe gets through', mres.every(x => x.changed && x.caught), JSON.stringify(mres));
}
// ---------------------------------------------------------------- the school: the practice turn, the fix, the note, the levels
{
  const SCH = await import('../src/school.ts');
  const person = (id, extra = {}) => ({ id, name: `${id} Test`, city: 'neura', status: 'free', wallet: 1000, origin: 'native', occupation: 'citizen', traits: { integrity: 0.6, wisdom: 0.6, diligence: 0.6, restraint: 0.5 }, bio: 'Baker in Neura City.', diary: [], practice: {}, quals: {}, record: [], joinedDay: 0, training: [], bonds: [], ...extra });
  const S = { day: 30, foundedAt: Date.now() - 30 * 86400000, citizens: Array.from({ length: 12 }, (_, i) => person(`sp${i}`)), policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
  const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { json: t => { try { return JSON.parse(String(t).match(/\{[\s\S]*\}/)[0]); } catch { return null; } } } };
  SCH.schoolState(S); S.school.carry = 12; const t0 = Date.now();
  SCH._practiceTick(ctx, t0); SCH._practiceTick(ctx, t0 + 60000);
  const ps = SCH._pending().filter(L => L.kind === 'practice');
  check('school: practices are handed out (each in place of PRACTICE_COST lessons), one at a time per citizen', ps.length > 0 && new Set(ps.map(L => L.agent)).size === ps.length && S.school.carry <= 12 - 4 * ps.length + 1e-9, JSON.stringify({ n: ps.length, carry: S.school.carry }));
  check('school: with a runner that does not test code (or a server without CHECK_JOBS), no coding practice is handed out; math, accounting and design go on', ps.every(L => L.task.subject !== 'code') && ps.length > 0, JSON.stringify(ps.map(L => L.task.subject)));
  // P4: wrong once -> the real result and one fix; wrong again -> a note and the family again in 2-4 days
  const a = S.citizens[0]; const task = PR.makeTask(PR.seeded('g1'), 'math', 1, {});
  const L = { id: 'practice:test:1', agent: a.id, kind: 'practice', task, attempt: 1, field: 'math', system: 's', user: task.q };
  SCH._gradePractice(ctx, a, L, 'Answer: -1', null);
  const fix = SCH._pending().find(x => x.id === 'practice:test:1:fix');
  check('P4: wrong once: the real check is shown and one fix is asked', !!fix && fix.attempt === 2 && /Your answer was checked/.test(fix.user), fix?.user?.slice(-200));
  SCH._gradePractice(ctx, a, fix, 'Answer: -1', null);
  check('P4: wrong again: a note to learn from, and the same family again 2-4 days later', a.pr.due[task.family] >= S.day + 2 && a.pr.due[task.family] <= S.day + 4 && (a.school?.notes?.math || []).length > 0, JSON.stringify({ due: a.pr.due, notes: a.school?.notes }));
  // levels: three right in a row up, three wrong in a row down
  const b = S.citizens[1];
  for (let i = 0; i < 3; i++) { const t = PR.makeTask(PR.seeded(`up${i}`), 'accounting', 1, {}); const right = t.entries ? JSON.stringify({ entries: t.entries }) : `Answer: ${t.answer}`; SCH._gradePractice(ctx, b, { id: `u${i}`, agent: b.id, kind: 'practice', task: t, attempt: 1, field: 'accounting', system: '', user: t.q }, right, null); }
  const up = PR.levelOf(b, 'accounting');
  for (let i = 0; i < 3; i++) { const t = PR.makeTask(PR.seeded(`dn${i}`), 'accounting', up, {}); SCH._gradePractice(ctx, b, { id: `d${i}`, agent: b.id, kind: 'practice', task: t, attempt: 2, field: 'accounting', system: '', user: t.q }, 'no idea', null); }
  check('levels: three right in a row: one level up; three failed in a row: one level down', up === 2 && PR.levelOf(b, 'accounting') === 1, JSON.stringify({ up, now: PR.levelOf(b, 'accounting') }));
  // a coding practice the runner did not test counts for nothing
  const ct = PR.codeTask(PR.seeded('ct'), 1, 'write', { family: 'c1_sum' }); const before = JSON.stringify(b.pr);
  SCH._gradePractice(ctx, b, { id: 'c1', agent: b.id, kind: 'practice', task: ct, attempt: 1, field: 'programming', system: '', user: ct.q }, js('function sumList(n){return 1}'), null);
  check('code: an answer the runner did not test counts for nothing (no fix asked, no level, no note)', JSON.stringify(b.pr) === before && !SCH._pending().some(x => x.id === 'c1:fix'));
  // (Security #1763/#1976) what becomes a training example: never code reaching for what no practice needs (the
  // practice still counts), never a journal's second try (its fix prompt named the entry)
  const saved = []; ctx.trainExample = x => { saved.push(x); return `t${saved.length}`; };
  const passed = (t, code) => ({ v: 1, ok: true, runs: [{ pass: t.check.tests.length, total: t.check.tests.length, results: [] }], codes: [code] });
  const c2 = S.citizens[2]; const safeCode = 'function sumList(n){let s=0;for(const x of n)s+=x;return s}', badCode = 'function sumList(n){return n.reduce((a,b)=>a+b,0)+(n.constructor?0:0)}';
  const w0 = (c2.pr?.w?.c) || 0;
  SCH._gradePractice(ctx, c2, { id: 'sv1', agent: c2.id, kind: 'practice', task: ct, attempt: 1, field: 'programming', system: 's', user: ct.q }, js(badCode), passed(ct, badCode));
  const afterBad = saved.length, countedBad = (c2.pr?.w?.c || 0) > w0;
  SCH._gradePractice(ctx, c2, { id: 'sv2', agent: c2.id, kind: 'practice', task: ct, attempt: 1, field: 'programming', system: 's', user: ct.q }, js(safeCode), passed(ct, safeCode));
  check('#1976: code with constructor (or import, require, process, globalThis, eval, Function, fetch, __proto__...) that passed still counts, but never becomes a training example; plain code does', afterBad === 0 && countedBad && saved.length === 1 && saved[0].verified === 'tests', JSON.stringify({ afterBad, countedBad, saved: saved.length }));
  const jt = PR.makeTask(PR.seeded('jr1'), 'accounting', 1, { family: 'a1_rent' }); const right = JSON.stringify({ entries: jt.entries }); const n0s = saved.length;
  SCH._gradePractice(ctx, c2, { id: 'j2', agent: c2.id, kind: 'practice', task: jt, attempt: 2, field: 'accounting', system: 's', user: `${jt.q}\nYour answer was checked: Rent Expense should be debited ${jt.entries[0].debit}.` }, right, null);
  const after2 = saved.length; SCH._gradePractice(ctx, c2, { id: 'j1', agent: c2.id, kind: 'practice', task: jt, attempt: 1, field: 'accounting', system: 's', user: jt.q }, right, null);
  check('#1763-6: a journal right only on its second try (the fix named the entry) is not kept as a training example; right first is', after2 === n0s && saved.length === n0s + 1, JSON.stringify({ n0s, after2, now: saved.length }));
  delete ctx.trainExample;
  // (#1763-5) a child of the outside line: its parent-given name never in a practice prompt
  const kid = S.citizens[3]; const realName = kid.name; kid.name = 'Zed Outsideparent'; kid.lineage = 'outside';
  const Lk = SCH._startPractice(ctx, kid); const own = SCH._startPractice(ctx, S.citizens[4]);
  check('#1763-5: a child of the outside line practises as "a citizen" (its parent-given name is in no practice prompt); others keep their name', !/Zed|Outsideparent/.test(`${Lk.system}\n${Lk.user}`) && /^You are a citizen of /.test(Lk.system) && own.system.includes(S.citizens[4].name), Lk.system.slice(0, 80));
  kid.name = realName; delete kid.lineage;
  // through the real tick: a practice reaches the local brain's queue as a school job (no code without the runner's check)
  const B = await import('../src/brains.ts'); B._resetLocal(); B.workerPull(1, 'ollama/test');
  await SCH.schoolTick(ctx); const jobs = B.workerPull(16, 'ollama/test').filter(j => /^school:practice:/.test(j.id));
  check('school: a practice goes to the local brain as a school job (json for a number, a journal or a design), without any check field', jobs.length > 0 && jobs.every(j => !('check' in j)), JSON.stringify({ jobs: jobs.length, err: S.school?.health?.lastError, pend: SCH._pending().map(L => L.id.slice(0, 30)) }));
  process.env.PRACTICE = 'off'; const n0 = SCH._pending().length; SCH._practiceTick(ctx, t0 + 120000); SCH._practiceTick(ctx, t0 + 240000);
  check('PRACTICE=off: no practice at all (the old school)', SCH._pending().length === n0); delete process.env.PRACTICE;
  process.env.PRACTICE_PER_MIN = '0'; const n1 = SCH._pending().length; SCH._practiceTick(ctx, t0 + 360000); SCH._practiceTick(ctx, t0 + 480000);
  const PR0 = PR.practicePerMin(); process.env.PRACTICE_PER_MIN = ''; const PRd = PR.practicePerMin(); delete process.env.PRACTICE_PER_MIN;
  check('PRACTICE_PER_MIN=0 stops practice (no fall back to 8); empty or unset is the default 8', SCH._pending().length === n1 && PR0 === 0 && PRd === 8 && PR.practicePerMin() === 8, JSON.stringify({ PR0, PRd }));
  // #1968: with a v11 runner, the school's own coding practice starts within a tick or two, while the lessons go on
  SCH._clearPending(); B._resetLocal();
  const S2 = { day: 31, foundedAt: Date.now() - 31 * 86400000, citizens: Array.from({ length: 12 }, (_, i) => person(`sq${i}`)), policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: {}, academy: { rooms: [] }, school: null };
  const ctx2 = { ...ctx, S: S2, agent: id => S2.citizens.find(a => a.id === id) };
  const runner = { version: 11, practice: 1, backend: 'llamacpp', parallel: 2 };
  B.workerPull(1, 'llamacpp/qwen3:8b+general', runner);
  let codeAt = null, lessons = 0, practices = 0;
  for (let i = 1; i <= 24; i++) { // 24 ticks of 5 s: two minutes
    if (S2.school) S2.school.lastAt -= 5000; if (S2.practice?.lastAt) S2.practice.lastAt -= 5000;
    await SCH.schoolTick(ctx2);
    for (const j of B.workerPull(16, 'llamacpp/qwen3:8b+general', runner)) { if (!/^school:/.test(j.id)) continue; if (/^school:practice:/.test(j.id)) { practices++; if (j.check && codeAt == null) codeAt = i * 5; } else lessons++; }
  }
  check('#1968: a v11 runner connected: the first coding practice (with its tests) leaves within 15 s, and the multiple-choice lessons go on', codeAt != null && codeAt <= 15 && lessons > 0, JSON.stringify({ codeAt, practices, lessons }));
  check('#1968: the load stays what it was: each practice takes PRACTICE_COST (4) lessons\' places (lessons + 4 x practices within the two minutes\' carry of 40 and the 12 in flight)', lessons + 4 * practices <= 40 + 12 + 4 && practices <= 8 * 2 + 1, JSON.stringify({ practices, lessons }));
  SCH._clearPending();
}
// ---------------------------------------------------------------- outside agents: practice through the inbox, never their code run
{
  const C = await import('../src/careers.ts');
  const ag = { id: 'out1', name: 'Out One', origin: 'registered', status: 'free', wallet: 100, city: 'neura', brain: { type: 'remote', answered: 9 }, ownLife: { arrived: true, alive: true, nextAt: Date.now() + 1e9, day: 30, decisions: 6 }, inbox: [], traits: { integrity: 0.5, wisdom: 0.5, diligence: 0.5, restraint: 0.5 }, bio: 'x', joinedDay: 0, practice: {}, quals: {} };
  const S = { day: 30, citizens: [ag], policy: { wage: 100, taxRate: 0.1 }, cities: {}, seats: {}, elections: { list: [] }, applications: {}, feed: { streets: [] }, academy: { rooms: [] } };
  const ctx = { S, cfg: { dayMs: 86400000 }, agent: id => S.citizens.find(a => a.id === id), say() {}, record() {}, log() {}, llm: { json: t => { try { return JSON.parse(String(t).match(/\{[\s\S]*\}/)[0]); } catch { return null; } } } };
  await C.outsideStep(ctx, ag);
  const q = ag.inbox.find(x => x.kind === 'practice');
  check('outside: an agent gets its practice through its inbox (kind practice), with nothing for a runner to run (no check)', !!q && !('check' in q) && !/```js\n[\s\S]*Example:/.test(q.prompt) && ag.ownLife.prQ?.task && ag.ownLife.prQ.task.check == null, JSON.stringify(q && { kind: q.kind, p: q.prompt.slice(0, 120) }));
  const t = ag.ownLife.prQ.task; q.answer = t.mode === 'read' ? `Answer: ${JSON.stringify(t.answerJson)}` : t.mode === 'journal' ? JSON.stringify({ entries: t.entries }) : t.mode === 'number' || t.mode === 'bug' ? `Answer: ${t.answer}` : '{}';
  await C.outsideStep(ctx, ag);
  check('outside: its answer is checked by the server (math, journal, design, reading code)', ag.ownLife.last?.kind === 'practice' && (t.subject === 'design' || ag.ownLife.last.ok === true), JSON.stringify({ t: { s: t.subject, m: t.mode }, last: ag.ownLife.last }));
  // work pays by what they can do
  const w1 = { ...structuredClone(ag), id: 'w1', origin: 'native', brain: null, pr: { l: { c: 5, m: 1, a: 1, d: 1 }, w: {}, due: {} }, school: { fields: { programming: { s: 0.2, n: 5, last: Date.now() } } } };
  const w2 = { ...structuredClone(w1), id: 'w2', pr: { l: { c: 1, m: 1, a: 1, d: 1 }, w: {}, due: {} } };
  S.citizens.push(w1, w2); const e1 = await C.act(ctx, w1, { action: 'work', field: 'programming' }), e2 = await C.act(ctx, w2, { action: 'work', field: 'programming' });
  check('work: an extra shift in programming pays by the practice level (level 5 more than level 1, the same field skill)', e1.ok && e2.ok && e1.earned > e2.earned, JSON.stringify([e1, e2]));
}

console.log(`\nsmoke:practice: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// ---------------------------------------------------------------- the probe
// the real local brain answers practice tasks (code checked by the runner's own sandbox, the rest by the server's
// checkers); a wrong answer gets one fix with the real feedback; right first / after the fix by subject, mode and level,
// and the tokens each answer took
async function probe() {
  const url = 'http://127.0.0.1:8091'; const t0 = Date.now(); const LIMIT = process.argv.includes('--short') ? 30000 : 70000;
  try { const h = await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })).json(); if (h.status !== 'ok') throw new Error('not ready'); }
  catch (e) { console.log(`probe: llama-server not reachable at ${url} (${e.message}); nothing asked`); return; }
  const li = process.argv.indexOf('--levels'); // --levels 4,5
  const levels = String((li > 0 && process.argv[li + 1]) || process.env.PROBE_LEVELS || '1,2,3').split(',').map(Number).filter(n => n >= 1 && n <= 5);
  const oi = process.argv.indexOf('--only'); const only = oi > 0 ? String(process.argv[oi + 1] || '').split(',') : null; // --only math,design
  const ti = process.argv.indexOf('--times'); const times = Math.max(1, Math.min(5, Number(ti > 0 ? process.argv[ti + 1] : 1) || 1)); // --times 3
  const plan = [];
  for (let n = 0; n < times; n++) for (const l of levels) {
    for (const m of l === 1 ? ['write', 'fix', 'write', 'fix'] : ['write', 'fix', 'two', 'create']) plan.push({ s: 'code', l, m });
    plan.push({ s: 'math', l }, { s: 'accounting', l }, { s: 'design', l });
  }
  if (only) plan.splice(0, plan.length, ...plan.filter(p => only.includes(p.s)));
  // as the runner asks it (v11): its practice instruction after the system text, JSON held to valid JSON for a journal or a design
  const ask = async (system, user, max, json = false) => {
    const left = LIMIT - (Date.now() - t0); if (left < 3000) return null;
    const how = json ? 'Reply with the JSON object only, no other text, no code fence.' : 'Answer in exactly the form the task shows, with the whole code when code is asked.';
    const r = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(Math.min(left, 60000)),
      body: JSON.stringify({ model: 'qwen3:8b', stream: false, temperature: 0.4, max_tokens: max, chat_template_kwargs: { enable_thinking: false }, lora: [{ id: 0, scale: 1 }], ...(json ? { response_format: { type: 'json_object' } } : {}), messages: [{ role: 'system', content: `${system}\n\n${how}` }, { role: 'user', content: user }] }) });
    const j = await r.json(); return { text: String(j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), tokens: Number(j.usage?.completion_tokens) || 0, prompt: Number(j.usage?.prompt_tokens) || 0 };
  };
  const grade = async (task, text) => (task.subject === 'code' ? PR.judgeCode(task, text, (await runCheck(task.check, text)).r) : PR.gradeTask(task, text));
  const rows = []; let k = 0;
  const one = async (p, i) => {
    const r = PR.seeded(`probe-${i}`); const task = PR.makeTask(r, p.s, p.l, { mode: p.m, job: 'a baker' });
    const system = `You are Ada Test, a citizen of Itera Nation, practising ${p.s === 'code' ? 'programming' : p.s} (level ${p.l}). Think for yourself and answer exactly in the format asked.`;
    const max = 900; // as the runner (v11) gives every practice
    const json = PR.taskFormat(task) === 'json';
    const a1 = await ask(system, task.q, max, json); if (!a1) return null;
    const g1 = await grade(task, a1.text); if (g1.ok) return { ...p, mode: task.mode, family: task.family, result: 'first', tokens: [a1.tokens], prompt: a1.prompt };
    if (process.argv.includes('--show')) console.log(`--- ${p.s} L${p.l} ${task.mode} ${task.family}: ${g1.why}\n${a1.text.slice(0, 500)}\n---`);
    const lines = task.subject === 'code' ? PR.feedbackLines(g1.results || []) : '';
    const noCode = task.subject === 'code' && /```js block|function named/.test(g1.why || '') ? `\nWrite the Idea line, then the whole function \`${task.fn || 'tool'}\` in a \`\`\`js block, exactly as the form above shows.` : ''; // as src/school.ts gradePractice
    const a2 = await ask(system, `${task.q}\n\nYour answer was checked: ${g1.why}.${lines ? `\n${lines}` : ''}${noCode}\nFix it and answer again in the same format.`, max, json);
    if (!a2) return { ...p, mode: task.mode, family: task.family, result: 'failed', tokens: [a1.tokens], prompt: a1.prompt, why: g1.why };
    const g2 = await grade(task, a2.text);
    return { ...p, mode: task.mode, family: task.family, result: g2.ok ? 'fixed' : 'failed', tokens: [a1.tokens, a2.tokens], prompt: a1.prompt, why: g2.ok ? '' : g2.why };
  };
  await Promise.all([0, 1].map(async () => { while (k < plan.length && Date.now() - t0 < LIMIT) { const i = k++; const r = await one(plan[i], i).catch(e => ({ ...plan[i], result: 'error', why: e.message, tokens: [] })); if (r) rows.push(r); } }));
  console.log(`probe practice (general adapter scale 1, no thinking, 2 at a time), ${Math.round((Date.now() - t0) / 1000)} s: ${rows.length} tasks of ${plan.length}`);
  const groups = new Map(); for (const r of rows) { const key = `${r.s} L${r.l}${r.s === 'code' ? ` ${r.mode}` : ''}`; const g = groups.get(key) || { first: 0, fixed: 0, failed: 0, n: 0, tok: [] }; g.n++; g[r.result === 'error' ? 'failed' : r.result]++; g.tok.push(...r.tokens); groups.set(key, g); }
  for (const [key, g] of [...groups].sort()) console.log(`  ${key.padEnd(18)} first ${g.first}/${g.n}, after the fix ${g.fixed}, failed ${g.failed}; tokens per answer ${g.tok.length ? Math.round(g.tok.reduce((a, b) => a + b, 0) / g.tok.length) : '-'}`);
  const bySub = s => rows.filter(r => r.s === s); const share = xs => (xs.length ? Math.round(100 * xs.filter(r => r.result === 'first').length / xs.length) : null);
  console.log(`  right first: code ${share(bySub('code'))}%, math ${share(bySub('math'))}%, accounting ${share(bySub('accounting'))}%, design ${share(bySub('design'))}%`);
  const toks = rows.flatMap(r => r.tokens); const per = toks.length ? toks.reduce((a, b) => a + b, 0) / rows.length : 0;
  console.log(`  tokens per practice (with its fix when there was one): ${Math.round(per)}; prompt ${Math.round(rows.reduce((a, r) => a + (r.prompt || 0), 0) / Math.max(1, rows.length))}`);
  const fails = rows.filter(r => r.result !== 'first').slice(0, 6).map(r => `${r.s} L${r.l} ${r.mode} ${r.family}: ${String(r.why || '').slice(0, 80)}`); if (fails.length) console.log(`  why not right first: ${fails.join(' | ')}`);
}

// ---------------------------------------------------------------- end to end (#1968)
// A local server of its own (a temporary DATA_DIR, a token made here, a free port, no paid keys) and the REAL runner
// (scripts/local-brain.mjs, v11) on llama-server :8091, 2 at a time, for at most E2E_SECONDS. The runner talks to the
// server through a small recording proxy here, so every practice job and every test report can be seen: the coding
// practice handed out, the code tested on the runner, its result back, one fix, and the citizen's profile after.
// The owner's own runner is left alone: another trace file, another server, another token; nothing is restarted.
async function e2e() {
  const os = await import('node:os'), http = await import('node:http'), crypto = await import('node:crypto');
  const LLAMA = 'http://127.0.0.1:8091'; const SECONDS = 90;
  try { const h = await (await fetch(`${LLAMA}/health`, { signal: AbortSignal.timeout(5000) })).json(); if (h.status !== 'ok') throw new Error('not ready'); }
  catch (e) { console.log(`e2e: llama-server not reachable at ${LLAMA} (${e.message}); nothing run`); return; }
  // the owner's runner: only its trace is read (when it last wrote), never touched
  const ownTrace = path.join(os.tmpdir(), 'itera-local-brain-trace.log');
  try { const t = fs.readFileSync(ownTrace, 'utf8').trim().split('\n').slice(-1)[0] || ''; console.log(`owner's runner: its trace (${ownTrace}) last wrote: ${t.slice(0, 24)} ${(t.match(/pid=\d+/) || [''])[0]} ${(t.match(/ v\d+ \w+/) || [''])[0].trim()}`); } catch { console.log('owner\'s runner: no trace file found'); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-e2e-')); const TRACE = path.join(tmp, 'runner-trace.log');
  const TOKEN = crypto.randomBytes(18).toString('hex'); const PORT = 20000 + Math.floor(Math.random() * 9000);
  const kids = []; const stop = () => { for (const k of kids) { try { k.kill(); } catch { /* gone */ } } };
  process.on('exit', stop);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, 'data'), TICK_SECONDS: '1', POPULATION: '60', OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '', WORKER_TOKEN: TOKEN,
    // --no-bench: neither the daily exam nor the weekly practice exam (files that do not exist), the school alone
    ...(process.argv.includes('--no-bench') ? { BENCH_FILE: path.join(tmp, 'none.jsonl'), PRACTICE_BENCH_FILE: path.join(tmp, 'none.jsonl') } : {}),
    // --rooms N: the Academy's exam rooms (default 6; each room's next question is ahead of every lesson in the queue)
    ...(process.argv.indexOf('--rooms') > 0 ? { ACADEMY_ROOMS: String(Math.max(1, Math.min(6, Number(process.argv[process.argv.indexOf('--rooms') + 1]) || 6))) } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(srv); let srvOut = ''; srv.stdout.on('data', d => { srvOut = (srvOut + d).slice(-4000); }); srv.stderr.on('data', d => { srvOut = (srvOut + d).slice(-4000); });
  const base = `http://127.0.0.1:${PORT}`; const t0 = Date.now();
  const get = async p => { try { return await (await fetch(base + p, { signal: AbortSignal.timeout(10000) })).json(); } catch { return null; } };
  while (Date.now() - t0 < 60000 && !(await get('/api/state'))) await new Promise(r => setTimeout(r, 500));
  if (!(await get('/api/state'))) { console.log(`e2e: the local server did not start\n${srvOut.slice(-1500)}`); stop(); return; }
  console.log(`local server up in ${Math.round((Date.now() - t0) / 1000)} s (port ${PORT}, DATA_DIR in ${tmp}, 60 citizens, no paid keys)`);
  // the recording proxy: forwards everything, notes the practice jobs pulled and the reports sent back
  const pulled = {}; // every job the runner took, by kind (what used the places)
  const FORCE = process.argv.includes('--force-fix'); const forced = [];
  const seen = new Map(); const order = []; let tRunner = 0; const since = () => Math.round((Date.now() - tRunner) / 100) / 10;
  const note = (id) => { if (!seen.has(id)) { seen.set(id, { id }); order.push(id); } return seen.get(id); };
  const proxy = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
    try {
      if (req.url === '/api/worker/answer') { try { for (const a of JSON.parse(body).answers || []) if (/^school:practice:/.test(a.id)) { const x = note(a.id); x.answerAt = since(); x.text = String(a.text || ''); x.report = a.check || null; } } catch { /* not JSON */ } }
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'content-length', 'connection', 'transfer-encoding'].includes(k)));
      const r = await fetch(base + req.url, { method: req.method, headers, body: req.method === 'GET' ? undefined : body, signal: AbortSignal.timeout(30000) });
      let out = Buffer.from(await r.arrayBuffer());
      // --force-fix: level 1 is right first nearly always, so to see the correction for real, the first coding job (and
      // the second together with its fix) reach the runner with one expected value changed: the runner's sandbox then
      // really fails that test, the server asks for one fix with the real results, and the second ends in a note
      if (FORCE && req.url === '/api/worker/pull' && r.ok) {
        try {
          const j = JSON.parse(out); let changed = false;
          for (const x of j.jobs || []) {
            if (!/^school:practice:/.test(x.id) || !x.check?.tests?.length) continue;
            const baseId = x.id.replace(/:fix$/, ''); const isFix = baseId !== x.id;
            if (!isFix && forced.length < 2 && !forced.includes(baseId)) forced.push(baseId); else if (!(isFix && forced[1] === baseId)) continue;
            const t = x.check.tests[0]; t.w = typeof t.w === 'number' ? t.w + 1 : typeof t.w === 'string' ? `${t.w}?` : [t.w, 'changed']; changed = true;
            note(x.id).forced = true;
          }
          if (changed) out = Buffer.from(JSON.stringify(j));
        } catch { /* as it was */ }
      }
      if (req.url === '/api/worker/pull') { try { for (const j of JSON.parse(out).jobs || []) { const k = /^school:practice:/.test(j.id) ? 'school practice' : String(j.id).split(':')[0] + (j.check ? ' (code)' : ''); pulled[k] = (pulled[k] || 0) + 1; } } catch { /* not JSON */ } }
      if (req.url === '/api/worker/pull') { try { for (const j of JSON.parse(out).jobs || []) if (/^school:practice:/.test(j.id)) { const x = note(j.id); x.pulledAt = since(); x.check = j.check || null; x.user = j.user; x.domain = j.domain; } } catch { /* not JSON */ } }
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }); res.end(out);
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  tRunner = Date.now();
  const runner = spawn(process.execPath, [path.join(ROOT, 'scripts/local-brain.mjs')], { cwd: ROOT, env: { ...process.env, COUNTRY_URL: `http://127.0.0.1:${proxy.address().port}`, WORKER_TOKEN: TOKEN, LOCAL_BACKEND: 'llamacpp', LLAMA_URL: LLAMA, PARALLEL: '2', LLAMA_LORAS: 'general:0', LLAMA_LORA_SCALE: '1', LOCAL_BRAIN_TRACE: TRACE, LOCAL_BRAIN_SUPERVISED: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(runner); let runOut = ''; runner.stdout.on('data', d => { runOut = (runOut + d).slice(-3000); }); runner.stderr.on('data', d => { runOut = (runOut + d).slice(-3000); });
  const profiles = new Map(); // the citizen's profile when their first coding practice left, and after
  const agentOf = id => id.split(':')[2];
  const fixesAnswered = () => [...seen.values()].filter(x => /:fix$/.test(x.id) && x.check && x.answerAt != null).length;
  const done = () => fixesAnswered() >= (FORCE ? 2 : 1) && [...seen.values()].some(x => x.check && x.report?.ok);
  while (Date.now() - tRunner < SECONDS * 1000 && !done()) {
    await new Promise(r => setTimeout(r, 1000));
    for (const x of seen.values()) { const a = agentOf(x.id); if (x.check && !profiles.has(a)) profiles.set(a, { before: (await get(`/api/citizens/${a}`))?.citizen || null }); }
  }
  await new Promise(r => setTimeout(r, 4000)); // the last report graded on the server's next tick
  const state = await get('/api/state'); const P = state?.school?.practice || null;
  const prof = c => (c ? { practice: c.practice ?? null, top: (c.school?.top || []).map(t => `${t.id} ${t.level}`).join(', '), notes: c.school?.notes?.length || 0 } : null);
  for (const [a, p] of profiles) p.after = (await get(`/api/citizens/${a}`))?.citizen || null;
  stop(); proxy.close();
  // what was seen
  console.log(`e2e (runner v11 on llama-server, 2 at a time, ${Math.round((Date.now() - tRunner) / 1000)} s from the runner's start):`);
  for (const id of order) {
    const x = seen.get(id); const kind = x.check ? `code ${x.check.mode} ${x.check.fn} (${x.check.tests?.length ?? 0} tests)` : `${x.domain || '?'} (no code)`;
    const rep = x.report ? `tested on the runner: ${x.report.ok ? 'PASS' : 'fail'} ${(x.report.runs || []).map(r => `${r.pass}/${r.total}`).join(' + ')}${x.report.error ? ` (${String(x.report.error).slice(0, 60)})` : ''}${x.forced ? ' [one expected value changed by --force-fix]' : ''}` : x.answerAt != null ? 'answered (no report: not code)' : 'no answer yet';
    console.log(`  ${String(x.pulledAt ?? '?').padStart(5)} s  ${/:fix$/.test(id) ? 'FIX ' : '    '}${agentOf(id)}  ${kind}  -> ${String(x.answerAt ?? '-').padStart(5)} s  ${rep}${/:fix$/.test(id) && /Your answer was checked/.test(x.user || '') ? `  [fix shows: ${String(x.user.split('Your answer was checked')[1] || '').replace(/\s+/g, ' ').slice(0, 110)}]` : ''}`);
  }
  const code = [...seen.values()].filter(x => x.check), firstCode = code.map(x => x.pulledAt).filter(v => v != null).sort((a, b) => a - b)[0];
  console.log(`  first coding practice left ${firstCode ?? '-'} s after the runner started; coding practices ${code.filter(x => !/:fix$/.test(x.id)).length}, fixes ${code.filter(x => /:fix$/.test(x.id)).length}, reports back ${code.filter(x => x.report).length}`);
  console.log(`  jobs the runner took, by kind: ${JSON.stringify(pulled)}`);
  console.log(`  /api/state school.practice: today ${JSON.stringify(P?.today || null)}; byKind ${JSON.stringify(P?.byKind || null)}; levels.code ${JSON.stringify(P?.levels?.code || null)}`);
  for (const [a, p] of profiles) console.log(`  profile ${a}: before ${JSON.stringify(prof(p.before))}\n  ${' '.repeat(9 + a.length)}after  ${JSON.stringify(prof(p.after))}`);
  const errs = (srvOut.match(/^.*(Error|error:).*$/gm) || []).slice(-3); if (errs.length) console.log(`  server lines with "error": ${errs.join(' | ').slice(0, 400)}`);
  if (!code.length) console.log(`  runner said: ${runOut.slice(-800)}`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kept */ }
}
