// Mixed brains smoke test: Claude (Anthropic API) + OpenRouter together, both mocked locally.
// Usage: node scripts/smoke-brains.mjs   (no network, no real keys)
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { smartAnswer } from './smoke-agents.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'country-brains-'));
// a port the system says is free right now, so two runs at once (from different boxes) never share a server
const PORT = await new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const BROKEN = 'z-ai/glm-5.3'; // a model many native citizens use "does not exist" at the mock: they must think offline, never on Claude
const seen = { claude: {}, openrouter: {} };

const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    const body = JSON.parse(b || '{}');
    const isClaude = req.url.includes('/v1/messages');
    const prompt = isClaude ? body.messages?.[0]?.content : body.messages?.find(m => m.role === 'user')?.content;
    const bucket = isClaude ? seen.claude : seen.openrouter;
    bucket[body.model] = (bucket[body.model] || 0) + 1;
    if (isClaude && body.fallbacks) seen.fallbacksParam = body.fallbacks;
    if (isClaude) (seen.claudeFallbacks ||= {})[body.model] = body.fallbacks ?? null;
    // an OpenRouter account with no credit left answers 402 to every call (17 Nov)
    // an account that runs out of credit and is topped up later: 402 while seen.orBroke is set
    if (!isClaude && req.headers.authorization === 'Bearer test-or-flaky' && seen.orBroke) { res.writeHead(402, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Insufficient credits"}}'); }
    if (!isClaude && req.headers.authorization === 'Bearer test-or-broke') { res.writeHead(402, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Insufficient credits"}}'); }
    // ...and 403 when one input is flagged by moderation (a visitor's words): that must not pause OpenRouter (#981)
    if (!isClaude && req.headers.authorization === 'Bearer test-or-mod') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Input flagged by moderation"}}'); }
    // the Messages API refuses (400 invalid_request_error) a lone surrogate, an empty text block, and here FORCE_400
    if (isClaude) {
      const texts = [...(body.system || []).map(s => s.text), ...(body.messages || []).map(m => typeof m.content === 'string' ? m.content : '')];
      const why = texts.some(t => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t)) ? 'invalid unicode: lone surrogate'
        : texts.some(t => t === '') ? 'text content blocks must be non-empty' : /FORCE_400/.test(String(prompt)) ? 'messages.0.content: something the test made up' : null;
      if (why) { (seen.bad400 ||= []).push(why); res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: why } })); }
    }
    res.writeHead(!isClaude && body.model === BROKEN ? 404 : 200, { 'content-type': 'application/json' });
    if (!isClaude && body.model === BROKEN) return res.end('{"error":{"message":"model not found"}}');
    // behaviour examples (19 Nov): a well-formed daily choice, or a reply in the wrong shape
    const text = /BEHAVIOR_JSON/.test(String(prompt)) ? '{"act":"study","why":"I want to understand the budget before I complain about it."}'
      : /BEHAVIOR_BAD/.test(String(prompt)) ? 'I would rather not choose.' : smartAnswer(String(prompt || ''));
    res.end(JSON.stringify(isClaude
      ? { id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 20 }, content: [{ type: 'text', text }] }
      : { id: 'c', choices: [{ message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 400, completion_tokens: 20 } }));
  });
});
await new Promise(r => mock.listen(0, '127.0.0.1', r));
const MOCK = `http://127.0.0.1:${mock.address().port}`;

const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, TICK_SECONDS: '0.1', DAY_SECONDS: '0.4', POPULATION: '300', LLM_DAILY_BUDGET_USD: '0', ELECTION_MIN_VOTING_MS: '0', LLM_PER_MIN: '600',
    ANTHROPIC_API_KEY: 'test-claude', ANTHROPIC_BASE_URL: MOCK, OPENROUTER_API_KEY: 'test-or', OPENROUTER_BASE_URL: MOCK },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = ''; child.stderr.on('data', d => { stderr += d; });
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { if (ok) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FAIL ${n} ${info}`); } };
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  const engines = new Set();
  const both = () => [...engines].some(e => /^openrouter:/.test(e)) && [...engines].some(e => /^claude:/.test(e));
  // sample decisions for at least 50 s, and up to 2 minutes until both routes have answered one
  for (let i = 0; i < 24 && (i < 10 || !both()); i++) { await wait(5000); try { const x = await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).json(); for (const d of x.decisions) engines.add(d.engine); } catch { /* booting */ } }
  const s = await (await fetch(`http://127.0.0.1:${PORT}/api/state`)).json();
  check('engine label says mixed', /mixed/.test(s.config.engineLabel), s.config.engineLabel);
  const orModels = Object.keys(seen.openrouter);
  check('several model families answered through OpenRouter', new Set(orModels.map(m => m.split('/')[0])).size >= 5, JSON.stringify(seen.openrouter));
  // Art. 25: the leadership thinks with Claude Opus; officials and citizens (anthropic/ ones included) through OpenRouter
  check('leadership thinks with Claude Opus directly', (seen.claude['claude-opus-5-5'] || 0) > 0, JSON.stringify(seen.claude));
  check('citizens with anthropic/ models think through OpenRouter, not Claude', Object.keys(seen.openrouter).some(m => m.startsWith('anthropic/')), JSON.stringify(Object.keys(seen.openrouter)));
  check('Opus requests opt into the server-side fallback', seen.fallbacksParam === 'default');
  // whether the running republic happens to pick a citizen on the broken model before LLM_PER_MIN runs out is
  // chance, so the broken model itself is tested directly below (teach section); here only what never varies
  check('no OpenRouter call of the running republic ever fell back to Claude', (s.llmUsage?.fallbacks || 0) === 0, JSON.stringify({ usage: s.llmUsage }));
  const byModel = s.llmUsage?.errorsByModel || {};
  check('every per-model error entry names its kind and time', Object.values(byModel).every(e => e.errors > 0 && ['http', 'timeout', 'bad-json', 'network', 'auth', 'rate-limit'].includes(e.lastKind) && typeof e.lastAt === 'string'), JSON.stringify(byModel));
  check('per-model error counts add up to the total', Object.values(byModel).reduce((t, e) => t + e.errors, 0) === s.llmUsage?.errors, JSON.stringify({ total: s.llmUsage?.errors, byModel }));
  check('every call is costed and the budget is published', (s.llmUsage?.costUsd || 0) > 0 && s.budget && typeof s.budget.spent === 'number', JSON.stringify(s.budget));

  check('decisions name the brain that answered', [...engines].some(e => /^openrouter:/.test(e)) && [...engines].some(e => /^claude:/.test(e)), JSON.stringify([...engines].slice(0, 12)));
  const wren = s.citizens.find(a => a.id === 'wren'); const aurel = s.citizens.find(a => a.id === 'aurel');
  // a profile shows the model that really thinks for the citizen: Claude Opus for a leader, their own model otherwise
  const shown = (a, own) => (a.tier === 'leader' ? /^claude-opus/.test(a.model) : a.model === own);
  check('profiles show the model that really thinks for each founder', shown(aurel, 'anthropic/claude-opus-5.5') && shown(wren, 'x-ai/grok-4.7'), `${aurel.tier}:${aurel.model} / ${wren.tier}:${wren.model}`);
  // the local-brain runner's self-description: only clamped numbers and a boolean survive
  const { cleanRunner } = await import('../src/brains.ts');
  const rc = cleanRunner({ version: 2, lifeTemperature: 0.9, examTemperature: 0.4, parallel: 99, context: 8192, supervised: true, path: 'C:/secret', version2: 'x', nested: { a: 1 } });
  check('runner info keeps only validated numbers and a boolean', JSON.stringify(rc) === JSON.stringify({ version: 2, lifeTemperature: 0.9, examTemperature: 0.4, parallel: 64, context: 8192, supervised: true }), JSON.stringify(rc));
  check('runner info rejects junk', cleanRunner('v2') === null && cleanRunner([2]) === null && cleanRunner({ version: '2', supervised: 'yes' }) === null && cleanRunner({ version: NaN }) === null && cleanRunner(undefined) === null);
  // paid: false (daily life, a visitor's poke) never reaches an agent's own brain: no bill on the owner's key, no inbox spam
  const { think } = await import('../src/brains.ts');
  const hosted = { id: 'h1', brain: { type: 'hosted', provider: 'anthropic', model: 'x', key: 'never-used' } };
  const remote = { id: 'r1', brain: { type: 'remote', status: 'active' }, inbox: [] };
  const th = await think({ S: {}, cfg: {} }, hosted, 'poke:h1:1', { system: 's', user: 'u', kind: 'poke', paid: false });
  const tr = await think({ S: {}, cfg: {} }, remote, 'poke:r1:1', { system: 's', user: 'u', kind: 'poke', paid: false });
  check('a free-only thought never calls an agent\'s hosted brain or fills a remote inbox', th.text === null && th.engine === 'offline' && tr.engine === 'offline' && remote.inbox.length === 0, JSON.stringify({ th, tr, inbox: remote.inbox.length }));
  // --- the school's teachers: teach() mixes providers by TRAIN_TEACHER_MIX, has its own paced budget inside the day's total
  check('/api/state publishes budget.train (spent, calls per provider, denied)', s.budget?.train && typeof s.budget.train.spent === 'number' && 'claude' in (s.budget.train.calls || {}) && 'openrouter' in s.budget.train.calls && typeof s.budget.train.denied === 'number', JSON.stringify(s.budget?.train));
  check('/api/state publishes budget.yesterday (null until a day has finished, #1242)', s.budget && 'yesterday' in s.budget && (s.budget.yesterday === null || typeof s.budget.yesterday.day === 'number'), JSON.stringify(s.budget?.yesterday));
  process.env.ANTHROPIC_BASE_URL = MOCK; // the SDK in this process talks to the same mock
  const { teach, trainBudgetState, budgetState, workerPull, workerAnswer, localStatus, saveExample, parseTeacherMix, _resetLocal, _setLocalOffline, trainPaceView, teachRoomNow, questionHash, claudeTotal, behaviorWanted, distillBehavior } = await import('../src/brains.ts');
  const { makeLLM } = await import('../src/llm.ts');
  const llmT = makeLLM({ anthropicKey: 'test-claude', orKey: 'test-or', orBase: MOCK, llmPerMin: 5000, claudeModel: 'claude-opus-5-5' }, () => {});
  const OR_T = 'deepseek/deepseek-v4-pro-0813', CL_T = 'claude-sonnet-5-5';
  // a model that does not exist at OpenRouter, asked for directly (no dependence on which citizen the republic picks):
  // the official thinks offline, Claude is never called in its place, and the failure is counted under that model
  {
    const { think: thinkB } = await import('../src/brains.ts');
    const bctx = { S: { day: 1, foundedAt: Date.now(), seats: {}, academy: { rooms: [] }, elections: { list: [] } }, cfg: { dailyBudgetUsd: 0, dayMs: 86400000 }, llm: llmT, agent: () => null };
    const official = { id: 'brokenfan', name: 'Broken Fan', model: BROKEN, office: 'council', status: 'free' };
    const orB = seen.openrouter[BROKEN] || 0, clB = Object.values(seen.claude).reduce((t, n) => t + n, 0);
    const rb = await thinkB(bctx, official, 'q-broken-1', { system: 's', user: 'Vote yes or no.', kind: 'vote' });
    const be = llmT.usage.errorsByModel[`openrouter:${BROKEN}`];
    check('a failing OpenRouter model costs no Claude call: that official thinks offline', rb.text == null && (seen.openrouter[BROKEN] || 0) === orB + 1 && Object.values(seen.claude).reduce((t, n) => t + n, 0) === clB && llmT.usage.fallbacks === 0, JSON.stringify({ rb, or: (seen.openrouter[BROKEN] || 0) - orB }));
    check('errors are counted per model with the kind of failure', be?.errors === 1 && be.lastKind === 'http' && be.lastStatus === 404 && typeof be.lastAt === 'string', JSON.stringify(llmT.usage.errorsByModel));
  }
  // 21 Dec: 524 Opus calls refused with 400. What the API cannot take is never sent (half an emoji left by a slice is
  // replaced, an empty system prompt left out, an empty question not asked), and a 400 that still comes back is
  // explained in the server log (type and the API's message, never the prompt) and typed in errorsByModel
  {
    const llmC = makeLLM({ anthropicKey: 'test-claude', orKey: 'test-or', orBase: MOCK, llmPerMin: 5000, claudeModel: 'claude-opus-5-5' }, () => {});
    const sent = () => seen.claude['claude-opus-5-5'] || 0;
    const c0 = sent(), b0 = (seen.bad400 || []).length;
    const half = 'Vote now \u{1F600}'.slice(0, -1); // ends in a lone high surrogate, as a slice can leave it
    const r1 = await llmC.askDetailed({ system: 'You judge. ' + half, user: 'Pick A or B. ' + half, claudeModel: 'claude-opus-5-5' });
    const r2 = await llmC.askDetailed({ system: '', user: 'Pick A or B.', claudeModel: 'claude-opus-5-5' });
    const errs = []; const ce = console.error; console.error = m => errs.push(String(m));
    let r3, r4;
    try {
      r3 = await llmC.askDetailed({ system: 's', user: '   ', claudeModel: 'claude-opus-5-5' });
      r4 = await llmC.askDetailed({ system: 's', user: 'FORCE_400 secret-words-here', claudeModel: 'claude-opus-5-5' });
    } finally { console.error = ce; }
    const e = llmC.usage.errorsByModel['claude:claude-opus-5-5'];
    check('Claude requests the API would refuse are fixed or not sent: half an emoji is replaced, an empty system prompt is left out (both answered), an empty question is not sent',
      !!r1.text && !!r2.text && r3.text == null && sent() - c0 === 3 && (seen.bad400 || []).length === b0 + 1, JSON.stringify({ r1: r1.via, r2: r2.via, r3: r3?.via, sent: sent() - c0, bad: (seen.bad400 || []).slice(b0) }));
    check('a 400 from Claude is explained: errorsByModel says invalid_request_error, the server log names the API\'s reason once (never the prompt text)',
      r4.text == null && e?.lastStatus === 400 && e.lastType === 'invalid_request_error' && errs.some(m => /refused the request: invalid_request_error: messages\.0\.content/.test(m))
      && errs.some(m => /empty question, not sent/.test(m)) && !errs.some(m => m.includes('secret-words')), JSON.stringify({ e, errs }));
  }
  // OpenRouter with no credit (402): paused after the first failure, instead of 198 of 198 calls failing (17 Nov)
  {
    const llmP = makeLLM({ anthropicKey: 'test-claude', orKey: 'test-or-broke', orBase: MOCK, llmPerMin: 5000, claudeModel: 'claude-opus-5-5' }, () => {});
    const hits = () => Object.values(seen.openrouter).reduce((t, n) => t + n, 0);
    const h0 = hits();
    const r1 = await llmP.askDetailed({ model: OR_T, system: 's', user: 'Pick A or B.', route: 'openrouter' });
    const r2 = await llmP.askDetailed({ model: OR_T, system: 's', user: 'Pick A or B.', route: 'openrouter' });
    const r3 = await llmP.askDetailed({ model: OR_T, system: 's', user: 'Pick A or B.', route: 'openrouter' });
    const pz = llmP.usage.openrouterPaused;
    check('OpenRouter 402 (no credit): the first call fails, then OpenRouter is paused: later calls are not sent, not counted as errors, and the pause says why and until when',
      r1.text == null && r2.text == null && r3.via === 'offline (openrouter paused)' && hits() - h0 === 1 && llmP.usage.errors === 1 && pz?.status === 402 && /credit/.test(pz.reason) && pz.skipped === 2 && new Date(pz.until) > new Date() && llmP.orPaused() === true,
      JSON.stringify({ sent: hits() - h0, errors: llmP.usage.errors, paused: pz, vias: [r1.via, r2.via, r3.via] }));
    // (30 Nov: 66 of 70 calls failed with 402) when a pause ends ONE call probes while the others keep waiting; each
    // 402 in a row doubles the pause (15, 30, 60 ... at most 240 min); an answer ends it and resets the pause
    {
      const llmF = makeLLM({ anthropicKey: 'test-claude', orKey: 'test-or-flaky', orBase: MOCK, llmPerMin: 5000, claudeModel: 'claude-opus-5-5' }, () => {});
      const ask = () => llmF.askDetailed({ model: OR_T, system: 's', user: 'Pick A or B.', route: 'openrouter' });
      const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
      const pauseMin = () => Math.round((Date.parse(llmF.usage.openrouterPaused.until) - Date.now()) / 60000);
      try {
        seen.orBroke = true;
        const f0 = hits();
        await ask(); const p1 = pauseMin();                                   // 1st 402: 15 min
        shift += 16 * 60000;
        const burst = await Promise.all(Array.from({ length: 6 }, ask));     // pause over: 6 at once, only 1 is sent
        const sentBurst = hits() - f0 - 1, p2 = pauseMin();                    // its 402: 30 min
        shift += 31 * 60000; await ask(); const p3 = pauseMin();              // 60 min
        for (let i = 0; i < 4; i++) { shift += 241 * 60000; await ask(); }   // capped at 240
        const p4 = pauseMin(), errs = llmF.usage.errors;
        seen.orBroke = false;                                                   // topped up
        shift += 241 * 60000;
        const back = await ask(), after = await ask();
        check('OpenRouter 402 again and again: after a pause one call probes while the others wait (6 at once: 1 sent), each 402 doubles the pause (15, 30, 60, at most 240 min)',
          p1 === 15 && sentBurst === 1 && burst.filter(r => r.via === 'offline (openrouter paused)').length === 5 && p2 === 30 && p3 === 60 && p4 === 240 && errs === 7,
          JSON.stringify({ p1, sentBurst, p2, p3, p4, errs, vias: burst.map(r => r.via) }));
        check('OpenRouter topped up: the probe answers, the pause is over (openrouterPaused null) and the next call goes straight through',
          back.text && back.via === `openrouter:${OR_T}` && after.text && llmF.usage.openrouterPaused === null && llmF.orPaused() === false,
          JSON.stringify({ back: back.via, after: after.via, paused: llmF.usage.openrouterPaused }));
        // and the next outage starts again at 15 minutes
        seen.orBroke = true; await ask(); const pAgain = pauseMin(); seen.orBroke = false;
        check('after a recovery the next 402 pauses for the base 15 minutes again', pAgain === 15, String(pAgain));
      } finally { Date.now = realNow; seen.orBroke = false; }
    }
    // a 403 (moderation flagged one input, e.g. a visitor's words) is an error for that call only: never a pause
    const llmM = makeLLM({ anthropicKey: 'test-claude', orKey: 'test-or-mod', orBase: MOCK, llmPerMin: 5000, claudeModel: 'claude-opus-5-5' }, () => {});
    const m0 = hits();
    const m1 = await llmM.askDetailed({ model: OR_T, system: 's', user: 'flagged words', route: 'openrouter' });
    const m2 = await llmM.askDetailed({ model: OR_T, system: 's', user: 'flagged words', route: 'openrouter' });
    check('OpenRouter 403 (moderation flagged an input) does not pause OpenRouter: each call is still sent and counted as an error (Security #981)',
      m1.text == null && m2.text == null && hits() - m0 === 2 && llmM.usage.errors === 2 && llmM.usage.openrouterPaused === null && llmM.orPaused() === false && m2.via !== 'offline (openrouter paused)',
      JSON.stringify({ sent: hits() - m0, errors: llmM.usage.errors, paused: llmM.usage.openrouterPaused }));
    const pctx = { S: { day: 1, foundedAt: Date.now() - 3600000 }, cfg: { dayMs: 86400000, dailyBudgetUsd: 25, trainBudgetUsd: 3, trainOrModel: OR_T, trainClaudeModel: CL_T, trainPerMin: 1e6 }, llm: llmP };
    const h1 = hits(); const lesson = await teach(pctx, { system: 'Teach.', user: 'Question: 2+2? A) 3 B) 4 C) 5 D) 6' });
    check('while OpenRouter is paused the school never picks it as a teacher (Claude within its share, or none)', hits() === h1 && (!lesson || lesson.teacher === 'claude'), JSON.stringify({ sent: hits() - h1, teacher: lesson?.teacher || null }));
  }
  // trainPerMin is lifted here (these checks run hundreds of lessons in a minute); its own check is further down
  const tctx = (cfg = {}, S = {}) => ({ S: { day: 1, foundedAt: Date.now() - 3600000, ...S }, cfg: { dayMs: 86400000, dailyBudgetUsd: 25, trainBudgetUsd: 3, trainOrModel: OR_T, trainClaudeModel: CL_T, trainPerMin: 1e6, ...cfg }, llm: llmT });
  const lesson = { system: 'You are a teacher.', user: 'Explain quorum in one line.' };
  const orBefore = seen.openrouter[OR_T] || 0, opusBefore = seen.claude['claude-opus-5-5'] || 0;
  const c1 = tctx({ trainMix: 'openrouter:100' }); const r1 = []; for (let i = 0; i < 6; i++) r1.push(await teach(c1, lesson));
  check('teach: TRAIN_TEACHER_MIX openrouter:100 sends every lesson to TRAIN_OR_MODEL and costs it', r1.every(r => r && r.engine === `openrouter:${OR_T}` && r.costUsd > 0 && r.text) && (seen.openrouter[OR_T] || 0) - orBefore === 6 && trainBudgetState(c1).calls.openrouter === 6, JSON.stringify(r1[0]));
  const c2 = tctx({ trainMix: 'claude:100', trainOrMinUsd: 0 }); const r2 = []; for (let i = 0; i < 4; i++) r2.push(await teach(c2, lesson));
  check('teach: claude:100 uses TRAIN_CLAUDE_MODEL without the server-side fallback (never Opus)', r2.every(r => r?.engine === `claude:${CL_T}`) && seen.claudeFallbacks?.[CL_T] === null && (seen.claude['claude-opus-5-5'] || 0) === opusBefore, JSON.stringify({ e: r2[0]?.engine, fb: seen.claudeFallbacks?.[CL_T] }));
  // dollars, not calls: half the day gone (pace 0.5), $0.20 a day, OpenRouter floor $0.15, mix 90/10. A Claude lesson
  // costs twice a deepseek one at the mock, so 10% of the dollars is only about 5% of the calls
  const half = { foundedAt: Date.now() - 11 * 3600000 };
  const c3 = tctx({ trainMix: 'openrouter:90,claude:10', trainBudgetUsd: 0.2, trainOrMinUsd: 0.15 }, half); let n3 = 0; for (let i = 0; i < 400 && await teach(c3, lesson); i++) n3++;
  const T3 = trainBudgetState(c3), k3 = T3.calls, by3 = T3.spentBy;
  const dollarShare = by3.claude / T3.spent, callShare = k3.claude / (k3.claude + k3.openrouter);
  check('teach: TRAIN_TEACHER_MIX splits dollars, not calls (90/10 -> ~10% of the dollars to Claude, ~5% of the calls)', dollarShare > 0.08 && dollarShare < 0.12 && callShare < 0.07 && Math.abs(by3.openrouter + by3.claude - T3.spent) < 1e-9, JSON.stringify({ by3, k3, dollarShare, callShare }));
  check('teach: spending stops at the paced allowance (TRAIN_BUDGET_USD x 0.5), OpenRouter over its floor', T3.spent <= 0.1 + 1e-9 && by3.openrouter >= 0.075 && T3.denied >= 1, JSON.stringify({ spent: T3.spent, by3, n3 }));
  check('teach: the leader / official / citizen shares never pay for the teachers', budgetState(c3).spent === 0 && budgetState(c3).leader === 0 && T3.spent > 0);
  {
    // the finished day survives the reset as budget.yesterday (ticket #1242)
    const yc = { S: { day: 12 }, cfg: { dailyBudgetUsd: 25 } };
    const B0 = budgetState(yc); const noLast = B0.last === undefined;
    Object.assign(B0, { spent: 1.234567, leader: 1.2, official: 0.034567, citizen: 0 }); B0.calls.leader = 9; B0.denied.leader = 4; B0.denied.official = 2;
    yc.S.day = 13; const B1 = budgetState(yc);
    const y = B1.last;
    check('budget: the finished day is kept as yesterday (day, spend per tier, calls, denied) after the daily reset, today starts at zero (ticket #1242)',
      noLast && y?.day === 12 && y.spent === 1.2346 && y.leader === 1.2 && y.official === 0.0346 && y.calls.leader === 9 && y.denied.leader === 4 && y.denied.official === 2 && B1.day === 13 && B1.spent === 0 && B1.denied.leader === 0 && budgetState(yc).last.day === 12,
      JSON.stringify({ y, B1 }));
  }
  // both teachers move through the day together (owner, 19 Nov: Claude no longer waits for OpenRouter's floor); the
  // floor stays safe because Claude is capped at (budget - floor) x pace (0.05 x 0.5 = 0.025)
  const c3b = tctx({ trainMix: 'claude:100', trainBudgetUsd: 0.2, trainOrMinUsd: 0.15 }, half);
  const view0 = trainPaceView(c3b); const seqB = []; let orAtFirstClaude = null;
  for (let i = 0; i < 400; i++) {
    const r = await teach(c3b, lesson); if (!r) break; seqB.push(r.teacher);
    if (r.teacher === 'claude' && orAtFirstClaude == null) orAtFirstClaude = trainBudgetState(c3b).spentBy.openrouter;
  }
  const by3b = trainBudgetState(c3b).spentBy;
  check('teach: Claude teaches from the start of the day (not after OpenRouter\'s floor), both toward their dollar targets; OpenRouter still reaches its minimum and Claude stays under its cap',
    seqB.slice(0, 3).includes('claude') && orAtFirstClaude < 0.075 && by3b.claude <= 0.025 + 1e-9 && by3b.claude >= 0.02 && by3b.openrouter >= 0.075 - 1e-9 && by3b.openrouter + by3b.claude <= 0.1 + 1e-9,
    JSON.stringify({ first: seqB.slice(0, 3), orAtFirstClaude, by3b }));
  check('budget: orShortUsd and claudeShortUsd say how far each teacher is behind (shortUsd both), so the school can ask lessons for both; no lesson is invented to fill it',
    view0.orShortUsd === 0.075 && view0.orMinNow === 0.075 && view0.claudeShortUsd === 0.025 && view0.shortUsd === 0.1 && trainPaceView(c3b).orShortUsd === 0 && trainPaceView(c3b).claudeShortUsd === 0,
    JSON.stringify({ view0, now: trainPaceView(c3b) }));
  // TRAIN_CLAUDE_TOTAL_USD: a credit for Claude across days; used up -> Claude stops, lessons go to OpenRouter
  {
    const ctot = tctx({ trainMix: 'claude:100', trainOrMinUsd: 0, trainClaudeTotalUsd: 0.01 });
    const seq = []; for (let i = 0; i < 60; i++) { const r = await teach(ctot, lesson); if (!r) break; seq.push(r.teacher); }
    const tt = claudeTotal(ctot); const v = trainPaceView(ctot);
    ctot.S.day = 2; const nextDay = []; for (let i = 0; i < 5; i++) { const r = await teach(ctot, lesson); if (r) nextDay.push(r.teacher); }
    check('TRAIN_CLAUDE_TOTAL_USD: Claude spends at most the credit in all (kept across days, shown as claudeTotalSpent/claudeTotalCap), then the lessons go to OpenRouter',
      seq.includes('claude') && tt.spent <= 0.01 + 1e-9 && tt.spent > 0 && seq.at(-1) === 'openrouter' && v.claudeTotalCap === 0.01 && v.claudeTotalSpent === Math.round(tt.spent * 10000) / 10000 && v.claudeShortUsd === 0
      && claudeTotal(ctot).spent === tt.spent && nextDay.length > 0 && !nextDay.includes('claude'), JSON.stringify({ seq: seq.slice(-3), spent: tt.spent, v: { cap: v.claudeTotalCap, spent: v.claudeTotalSpent }, nextDay }));
    // a restart: the state is saved and loaded again (JSON), a new context, the same credit used: Claude stays stopped
    const reS = JSON.parse(JSON.stringify(ctot.S)); const re = { ...ctot, S: reS };
    const afterRestart = []; for (let i = 0; i < 5; i++) { const r = await teach(re, lesson); if (r) afterRestart.push(r.teacher); }
    check('TRAIN_CLAUDE_TOTAL_USD survives a restart (kept in the state): the same spent, the same cap, still no Claude lesson', claudeTotal(re).spent === tt.spent && claudeTotal(re).cap === 0.01 && claudeTotal(re).since === tt.since && afterRestart.length > 0 && !afterRestart.includes('claude'),
      JSON.stringify({ spent: claudeTotal(re).spent, afterRestart }));
    const free = tctx({ trainMix: 'claude:100', trainOrMinUsd: 0 });
    check('without TRAIN_CLAUDE_TOTAL_USD there is no credit limit (as before)', claudeTotal(free).cap === null && trainPaceView(free).claudeTotalCap === null);
  }
  // behaviour examples: a citizen's own choice answered again by Claude, saved only in the right shape, never wrongdoing
  {
    const rows = [];
    const bc = { S: { day: 1, foundedAt: Date.now() - 3600000 }, cfg: { dayMs: 86400000, dailyBudgetUsd: 25, trainBudgetUsd: 3, trainOrMinUsd: 1, trainMix: 'openrouter:39,claude:61', trainOrModel: OR_T, trainClaudeModel: CL_T, trainPerMin: 1e6, trainBehaviorShare: 0.4 },
      llm: llmT, trainExample: row => { rows.push(row); return rows.length; } };
    const cit = { id: 'c1', name: 'Cora', faction: 'civilian' };
    const w = {
      life: behaviorWanted(bc, cit, { kind: 'life', system: 'You are Cora.', user: 'Choose your day. Menu: work, study, rest' }),
      voice: behaviorWanted(bc, cit, { kind: 'question', distill: 'voice', system: 'You are Cora.', user: 'Back an aspiration or voice your own.' }),
      crime: behaviorWanted(bc, cit, { kind: 'life', system: 'You are Cora.', user: 'Menu: work, pickpocket a tourist, rest' }),
      bribe: behaviorWanted(bc, cit, { kind: 'life', system: 'You are Cora.', user: 'Menu: work, rest', options: ['work', 'offer a bribe'] }),
      underworld: behaviorWanted(bc, { ...cit, faction: 'underworld' }, { kind: 'life', system: 'You are Cora.', user: 'Menu: work, rest' }),
      school: behaviorWanted(bc, cit, { kind: 'train', system: 'You are Cora.', user: 'Question: 2+2?' }),
      vote: behaviorWanted(bc, cit, { kind: 'vote', system: 'You are Cora.', user: 'Vote.' }),
    };
    check('behaviour examples: daily life and the marked kinds (voice, reflection, plan) only; never a choice that touches wrongdoing (pickpocket, bribe, the underworld), never school or votes',
      w.life === 'life' && w.voice === 'voice' && w.crime === null && w.bribe === null && w.underworld === null && w.school === null && w.vote === null && trainBudgetState(bc).behavior.skipped === 3, JSON.stringify(w));
    // distill: false is a firm no (a thought that was offered a wrong, in words the regex does not know)
    const sk0 = trainBudgetState(bc).behavior.skipped;
    const firmNo = behaviorWanted(bc, cit, { kind: 'life', distill: false, system: 'You are Cora.', user: 'Menu: work, rest, take the shopkeeper\'s coins while he looks away' });
    const firmNo2 = behaviorWanted(bc, cit, { kind: 'life', distill: false, system: 'You are Cora.', user: 'Choose your day. Menu: work, study, rest' });
    check('distill: false is a firm no: no behaviour example even for daily life with harmless words (ticket #1130)', firmNo === null && firmNo2 === null && trainBudgetState(bc).behavior.skipped === sk0 + 2, JSON.stringify({ firmNo, firmNo2 }));
    const okRow = await distillBehavior(bc, cit, { purpose: 'life', system: 'You are Cora.', user: 'BEHAVIOR_JSON Choose your day. Menu: work, study, rest', format: 'json', options: ['work', 'study', 'rest'], student: '{"act":"rest"}', studentEngine: 'local:qwen3:8b' });
    const badRow = await distillBehavior(bc, cit, { purpose: 'life', system: 'You are Cora.', user: 'BEHAVIOR_BAD Choose your day. Menu: work, study, rest', format: 'json', options: ['work', 'study', 'rest'], student: '{"act":"rest"}', studentEngine: 'local:qwen3:8b' });
    const B = trainBudgetState(bc).behavior, r0 = rows[0];
    check('a behaviour example in the right shape is saved (domain behavior, purpose behavior:life, Claude as teacher, the citizen\'s own answer kept as the student\'s); a reply in the wrong shape is not',
      okRow === true && badRow === null && rows.length === 1 && r0.domain === 'behavior' && r0.purpose === 'behavior:life' && r0.teacherKind === 'claude' && r0.verified === 'format' && /rest/.test(r0.student) && B.kept === 1 && B.invalid === 1 && B.calls === 2,
      JSON.stringify({ okRow, badRow, rows: rows.map(r => [r.domain, r.purpose, r.teacherKind, r.verified]), B }));
    check('behaviour examples are paid as Claude teacher calls (budget.train.spentBy.claude, the credit) and shown in budget.train.behavior', trainBudgetState(bc).spentBy.claude >= B.spent && B.spent > 0 && trainPaceView(bc).behavior.calls === 2,
      JSON.stringify(trainPaceView(bc).behavior));
    const zero = { ...bc, cfg: { ...bc.cfg, trainBehaviorShare: 0 } };
    const before = Object.values(seen.claude).reduce((t, n) => t + n, 0);
    const none = await distillBehavior(zero, cit, { purpose: 'life', system: 'x', user: 'BEHAVIOR_JSON Menu: work', format: 'json', options: ['work'] });
    check('TRAIN_BEHAVIOR_SHARE=0: no behaviour example is asked (no Claude call)', none === null && Object.values(seen.claude).reduce((t, n) => t + n, 0) === before);
    // at most 2 at a time: 4 asked together, 2 go to Claude, the other 2 are not asked
    const claudeHits = () => Object.values(seen.claude).reduce((t, n) => t + n, 0);
    const pc = { ...bc, S: { day: 1, foundedAt: Date.now() - 3600000 } };
    const h0 = claudeHits();
    const four = await Promise.all([0, 1, 2, 3].map(i => distillBehavior(pc, cit, { purpose: 'life', system: 'You are Cora.', user: `BEHAVIOR_JSON together ${i}. Menu: work, study, rest`, format: 'json', options: ['work', 'study', 'rest'] })));
    check('behaviour examples: at most 2 at a time (4 asked together: 2 Claude calls, 2 not asked)', claudeHits() - h0 === 2 && four.filter(x => x === null).length === 2, JSON.stringify({ calls: claudeHits() - h0, four }));
    // TRAIN_BEHAVIOR_SHARE: never more than its share of Claude's dollar target (here 10% of it), then no more asks
    const sc = { ...bc, S: { day: 1, foundedAt: Date.now() - 3600000 }, cfg: { ...bc.cfg, trainBehaviorShare: 0.1 } };
    const target = trainPaceView(sc).claudeShortUsd; // nothing spent yet: Claude's whole target so far
    let asked = 0; for (let i = 0; i < 200; i++) { const h = claudeHits(); await distillBehavior(sc, cit, { purpose: 'life', system: 'You are Cora.', user: `BEHAVIOR_JSON share ${i}. Menu: work, study, rest`, format: 'json', options: ['work', 'study', 'rest'] }); if (claudeHits() > h) asked++; else break; }
    const Bs = trainBudgetState(sc).behavior;
    check('TRAIN_BEHAVIOR_SHARE caps the behaviour examples at that share of Claude\'s dollar target, then they stop', target > 0 && asked >= 1 && asked < 200 && Bs.spent <= 0.1 * target + 1e-9, JSON.stringify({ target, asked, spent: Bs.spent, cap: 0.1 * target }));
  }
  // the talent programme: gifted citizens get OpenRouter even when the mix favours Claude, counted apart
  const cg = tctx({ trainMix: 'claude:100', trainOrMinUsd: 0 });
  const g1 = await teach(cg, { ...lesson, gifted: true }), g2 = await teach(cg, { ...lesson, purpose: 'gifted:math' }), g3 = await teach(cg, lesson);
  const Tg = trainBudgetState(cg);
  check('teach: gifted citizens (gifted: true or purpose gifted...) get the OpenRouter teacher, counted in budget.train.gifted', g1?.teacher === 'openrouter' && g1.gifted && g2?.teacher === 'openrouter' && g3?.teacher === 'claude' && Tg.gifted.calls === 2 && Tg.gifted.spent > 0, JSON.stringify({ g1: g1?.teacher, g2: g2?.teacher, g3: g3?.teacher, gifted: Tg.gifted }));
  // children of two AI citizens (bayi-ai F5, F10): a child's teacher (purpose kid:<field>) has its own caps, in all
  // (KIDS_TEACH_USD_PER_DAY) and per child (3 calls a day), the calls still running counted; Claude's answers for a
  // child never enter the dataset. A provider we hold open shows the running calls
  {
    const { kidsTeachState, KIDS_TEACH_CALLS_PER_CHILD } = await import('../src/brains.ts');
    const held = []; let asked = 0;
    const llmK = { enabled: true, hasOR: true, hasClaude: false, orPaused: () => false, askDetailed: () => { asked++; return new Promise(res => held.push(res)); } };
    const kctx = (cfg = {}) => ({ S: { day: 1, foundedAt: Date.now() - 3600000 }, cfg: { dayMs: 86400000, dailyBudgetUsd: 1000, trainBudgetUsd: 1000, trainOrMinUsd: 0, trainMix: 'openrouter:100', trainPerMin: 1e6, ...cfg }, llm: llmK });
    const kid = id => ({ id, name: id, origin: 'native', childhood: { stage: 'sd', since: 1, born: 1 } });
    const kl = { system: 'Teach a child.', user: 'Why is the sky blue?', purpose: 'kid:physics' };
    // per child: 5 lessons asked together for one child -> 3 calls start, 2 refused at once; another child still gets one
    const pc = kctx({ kidsTeachUsd: 1000 });
    const five = [1, 2, 3, 4, 5].map(() => teach(pc, { ...kl, student: kid('child-aaaaaaaaaaaaaaaaaaaa') }));
    await new Promise(r => setTimeout(r, 10));
    const startedOne = asked, other = teach(pc, { ...kl, student: kid('child-bbbbbbbbbbbbbbbbbbbb') });
    await new Promise(r => setTimeout(r, 10));
    const startedTwo = asked;
    while (held.length) held.shift()({ text: 'Light scatters.', via: 'openrouter:test', cost: 0.001 });
    const outFive = await Promise.all(five); await other;
    const later = await teach(pc, { ...kl, student: kid('child-aaaaaaaaaaaaaaaaaaaa') });
    const Kp = kidsTeachState(pc);
    check(`children's teachers: at most ${KIDS_TEACH_CALLS_PER_CHILD} calls a day per child, the running ones counted (5 asked together: 3 sent, 2 refused; a 4th later refused); another child is not held back`,
      startedOne === 3 && startedTwo === 4 && outFive.filter(Boolean).length === 3 && later === null && Kp.byChild['child-aaaaaaaaaaaaaaaaaaaa'] === 3 && Kp.byChild['child-bbbbbbbbbbbbbbbbbbbb'] === 1 && Kp.calls === 4 && Kp.denied === 3,
      JSON.stringify({ startedOne, startedTwo, done: outFive.map(Boolean), later, K: { calls: Kp.calls, denied: Kp.denied, byChild: Kp.byChild } }));
    // in all: a cap of 2.5 lessons' estimated cost -> 2 calls run at once for 10 children, the others refused; once
    // they are paid the next one is refused too (spent + its estimate > cap); cap 0 = no paid teacher for children
    asked = 0;
    const est = kidsTeachState(pc).est;
    const tc = kctx({ kidsTeachUsd: est * 2.5 });
    const ten = Array.from({ length: 10 }, (_, i) => teach(tc, { ...kl, student: kid(`child-${String(i).padStart(20, 'c')}`) }));
    await new Promise(r => setTimeout(r, 10));
    const runningAtOnce = asked, runningSeen = kidsTeachState(tc).running;
    while (held.length) held.shift()({ text: 'ok', via: 'openrouter:test', cost: est });
    const outTen = await Promise.all(ten);
    const after = await teach(tc, { ...kl, student: kid('child-dddddddddddddddddddd') });
    const Kt = kidsTeachState(tc);
    const zero = kctx({ kidsTeachUsd: 0 }); const before0 = asked; const z = await teach(zero, { ...kl, student: kid('child-eeeeeeeeeeeeeeeeeeee') });
    const noStudent = await teach(pc, { ...kl, student: null });
    check('children\'s teachers: the day\'s cap in dollars counts the calls still running (10 children asked together with room for 2.5 lessons: 2 sent, 8 refused; then the next refused); cap 0 = none; a kid: lesson without its child is refused',
      runningAtOnce === 2 && runningSeen === 2 && outTen.filter(Boolean).length === 2 && after === null && Kt.spent <= est * 2.5 + 1e-12 && z === null && asked === before0 && noStudent === null,
      JSON.stringify({ est, runningAtOnce, runningSeen, sent: outTen.filter(Boolean).length, after, spent: Kt.spent, cap: Kt.cap, zero: z, asked }));
    // F10: a lesson for a child answered by Claude is never a dataset example; the same lesson by OpenRouter (key matched) is
    const kept = []; const dctx = { S: { day: 1, foundedAt: Date.now() }, cfg: {}, trainExample: e => { kept.push(e); return kept.length; } };
    const fromClaude = saveExample(dctx, { question: 'Kid question one? A) x B) y', teacher: 'B) y', teacherEngine: 'claude:claude-sonnet-5-5', purpose: 'kid:math', answerKey: 'B' });
    const fromOR = saveExample(dctx, { question: 'Kid question two? A) x B) y', teacher: 'B) y', teacherEngine: 'openrouter:x', purpose: 'kid:math', answerKey: 'B' });
    check('saveExample: a child\'s lesson (purpose kid:*) answered by Claude is refused (bayi-ai F10); the same from OpenRouter with the key matched is kept',
      fromClaude === false && fromOR === true && kept.length === 1 && kept[0].purpose === 'kid:math', JSON.stringify({ fromClaude, fromOR, kept: kept.map(e => e.teacherKind) }));
  }
  // TRAIN_PER_MIN: teachers share LLM_PER_MIN with the government (the school's catching up included), so every teacher
  // call stops at the teachers' own per-minute cap; by default a quarter of LLM_PER_MIN, none without it
  const pp = () => tctx({ trainMix: 'openrouter:90,claude:10', trainBudgetUsd: 20, trainOrMinUsd: 15 }, half);
  for (let i = 0; i < 3; i++) await teach(pp(), lesson); // at least 3 teacher calls in the last minute
  const pCap = tctx({ trainMix: 'openrouter:100', trainBudgetUsd: 20, trainOrMinUsd: 15, trainPerMin: 3 }, half);
  const capRoom = teachRoomNow(pCap), capTeach = await teach(pCap, lesson);
  const pQuarter = tctx({ trainMix: 'openrouter:100', trainBudgetUsd: 20, trainOrMinUsd: 15, trainPerMin: undefined, llmPerMin: 8 }, half); // a quarter of 8 = 2
  const pFree = tctx({ trainMix: 'openrouter:100', trainBudgetUsd: 20, trainOrMinUsd: 15, trainPerMin: undefined, llmPerMin: undefined }, half);
  check('pacing: at TRAIN_PER_MIN teacher calls a minute no more are made (the government keeps its LLM_PER_MIN)', capRoom === 0 && capTeach === null && trainBudgetState(pCap).denied >= 1, JSON.stringify({ capRoom, capTeach }));
  check('pacing: by default the teachers get a quarter of LLM_PER_MIN, and no extra cap without LLM_PER_MIN', teachRoomNow(pQuarter) === 0 && (await teach(pQuarter, lesson)) === null && teachRoomNow(pFree) === Infinity, JSON.stringify({ quarter: teachRoomNow(pQuarter), free: teachRoomNow(pFree) }));
  // a new republic day: yesterday's OpenRouter shortfall is kept for the record, today's counters start at zero
  c3b.S.day = 2; const Tn = trainBudgetState(c3b);
  check('budget: at the day\'s end the OpenRouter shortfall against TRAIN_OR_MIN_USD is kept as yesterday.orShortUsd', Tn.last?.day === 1 && Math.abs(Tn.last.orShortUsd - (0.15 - by3b.openrouter)) < 0.0001 && Tn.spentBy.openrouter === 0 && Tn.spent === 0, JSON.stringify(Tn.last));
  const c4 = tctx({ trainMix: 'openrouter:100', trainBudgetUsd: 0.024 }); const r4 = []; for (let i = 0; i < 8; i++) r4.push(await teach(c4, lesson));
  const T4 = trainBudgetState(c4), cut = r4.findIndex(x => x === null);
  check('teach: when the training budget (paced) is spent the answer is null (the school goes on locally)', cut >= 1 && r4.slice(cut).every(x => x === null) && T4.denied >= 1 && T4.spent <= 0.024 * 2 / 24 + 1e-9, JSON.stringify({ cut, spent: T4.spent, denied: T4.denied }));
  const c5 = tctx({ trainMix: 'openrouter:100', dailyBudgetUsd: 1 }, { thinkBudget: { day: 1, spent: 5, leader: 5, official: 0, citizen: 0, calls: { leader: 1, official: 0, citizen: 0 }, denied: { leader: 0, official: 0, citizen: 0 } } });
  const c6 = tctx({ trainBudgetUsd: 0 });
  check('teach: only headroom under the day\'s total; TRAIN_BUDGET_USD=0 means no paid teacher', (await teach(c5, lesson)) === null && (await teach(c6, lesson)) === null);
  check('teacher mix parsing: junk falls back to 70/30', JSON.stringify(parseTeacherMix('x:1,claude:abc')) === '{"openrouter":70,"claude":30}' && parseTeacherMix('claude:100').claude === 100);

  // --- the local brain's queue: training is last, even for an aspirant, and lapses without counting as an error
  const qS ={ day: 1, academy: { rooms: [{ agentId: 'asp' }] }, elections: { list: [] }, seats: {} };
  const qctx = { S: qS, cfg: {}, llm: { enabled: false } };
  const cit = id => ({ id, model: 'x', status: 'free' });
  workerPull(16); // the runner is online (drains anything older)
  await think(qctx, cit('c1'), 'q-train-c1', { system: 's', user: 'u', kind: 'train' });
  await think(qctx, cit('asp'), 'q-train-asp', { system: 's', user: 'u', kind: 'train' });
  await think(qctx, cit('c2'), 'q-life-c2', { system: 's', user: 'u', kind: 'life', paid: false });
  await think(qctx, cit('asp'), 'q-exam-asp', { system: 's', user: 'u', kind: 'exam' });
  await think(qctx, cit('asp'), 'q-night-asp', { system: 's', user: 'u', kind: 'night', paid: false });
  const order = workerPull(16).map(j => j.id).filter(id => /^q-(train|life|exam|night)-/.test(id));
  check('local queue: an aspirant\'s exam goes first; school, night school and daily life are all served (no starving)', order[0] === 'q-exam-asp' && order.length === 5 && ['q-life-c2', 'q-train-c1', 'q-train-asp', 'q-night-asp'].every(id => order.includes(id)), JSON.stringify(order));
  // a training job waits up to 15 minutes before it lapses (it may stand behind daily life), and lapsing is not an error
  const realNow = Date.now; const exp0 = localStatus().expired, texp0 = localStatus().trainExpired;
  try {
    Date.now = () => realNow() + 200000; workerPull(0);
    const still = await think(qctx, cit('c1'), 'q-train-c1', { system: 's', user: 'u', kind: 'train' });
    Date.now = () => realNow() + 16 * 60000; workerPull(0);
    const lapsed = await think(qctx, cit('c1'), 'q-train-c1', { system: 's', user: 'u', kind: 'train' });
    check('local queue: a training job is still waiting after 200 s, lapses only after 15 min, and is not counted as a failed job', still.pending === true && lapsed.engine === 'offline (local queue full)' && localStatus().expired === exp0 && localStatus().trainExpired === texp0 + 1, JSON.stringify({ still, lapsed, st: localStatus() }));
  } finally { Date.now = realNow; }
  // fair share: with daily life and training both waiting, 2 of every 5 jobs handed out are training (LOCAL_TRAIN_SHARE 0.4),
  // exams and votes still go first; the runner pulls one job at a time, as scripts/local-brain.mjs does
  _resetLocal(); workerPull(0); // an empty queue, the runner online
  const fs = n => `q-fs-${n}`;
  for (let i = 0; i < 60; i++) await think(qctx, cit('fl' + i), fs('life-' + i), { system: 's', user: 'u', kind: 'life', paid: false });
  for (let i = 0; i < 60; i++) await think(qctx, cit('ft' + i), fs('train-' + i), { system: 's', user: 'u', kind: 'train' });
  await think(qctx, cit('asp'), fs('exam-asp'), { system: 's', user: 'u', kind: 'exam' });
  await think(qctx, cit('fv'), fs('vote-fv'), { system: 's', user: 'u', kind: 'vote' });
  const handed = []; for (let i = 0; i < 52; i++) handed.push(...workerPull(1).map(j => j.id));
  const afterFirst = handed.slice(2), trainShare = afterFirst.filter(id => id.includes('-train-')).length / afterFirst.length;
  check('local queue: exam and vote first, then 40% of what is handed out is training while daily life waits too', handed[0] === fs('exam-asp') && handed[1] === fs('vote-fv') && afterFirst.length === 50 && Math.abs(trainShare - 0.4) <= 0.04, JSON.stringify({ first: handed.slice(0, 3), trainShare, n: afterFirst.length }));
  check('local queue: training is handed out evenly, not in one burst (at most 1 in a row)', !afterFirst.some((id, i) => i && id.includes('-train-') && afterFirst[i - 1].includes('-train-')), afterFirst.map(id => id.includes('-train-') ? 'T' : 'L').join(''));
  check('localBrain shows the training share and how many training jobs wait', localStatus().trainShare === 0.4 && typeof localStatus().queuedTrain === 'number', JSON.stringify(localStatus()));
  // LOCAL_CTX (default 3072): a prompt that cannot fit the local model's context is never queued (owner, 29 Nov: a ballot
  // of 1,690 candidates came to 177,549 tokens); it goes the next way and is counted as localBrain.tooLong
  {
    _resetLocal(); workerPull(0);
    const tl0 = localStatus().tooLong;
    const huge = 'candidate '.repeat(1000) + 'zqzq'; // ~10,000 chars: ~3,130 tokens + 400 for the reply > 3,072
    const fits = 'y'.repeat(8000);                    // ~2,500 + 400 = 2,900: fits
    const logs = []; const cl = console.log; console.log = m => logs.push(String(m));
    let rVote, rLife, rFit, rPaid, paidCalls = 0;
    try {
      rVote = await think(qctx, cit('tl1'), 'q-tl-vote', { system: 's', user: huge, kind: 'vote' });
      rLife = await think(qctx, cit('tl2'), 'q-tl-life', { system: 's', user: huge, kind: 'life', paid: false });
      rFit = await think(qctx, cit('tl3'), 'q-tl-fit', { system: 's', user: fits, kind: 'life', paid: false });
      // with the paid API on, the too-long question of a citizen goes there (within the day's budget)
      const pctx = { S: { ...qS, foundedAt: Date.now() - 3600000 }, cfg: { dailyBudgetUsd: 25, dayMs: 86400000 }, llm: { enabled: true, askDetailed: async () => { paidCalls++; return { text: 'B', via: 'openrouter:test', cost: 0.001 }; } } };
      rPaid = await think(pctx, cit('tl4'), 'q-tl-paid', { system: 's', user: huge, kind: 'vote' });
    } finally { console.log = cl; }
    const queuedIds = workerPull(16).map(j => j.id);
    const lines = logs.filter(m => m.startsWith('[local]'));
    check('LOCAL_CTX: a prompt too long for the local model is never queued; daily life reads offline, a vote goes the next way (paid API when on), counted as localBrain.tooLong; one that fits is queued',
      !rVote?.pending && rLife?.engine === 'offline (too long for the local brain)' && rFit?.pending === true && rPaid?.engine === 'openrouter:test' && paidCalls === 1
      && queuedIds.includes('q-tl-fit') && !queuedIds.some(id => ['q-tl-vote', 'q-tl-life', 'q-tl-paid'].includes(id)) && localStatus().tooLong === tl0 + 3 && localStatus().ctx === 3072,
      JSON.stringify({ rVote, rLife, rFit, rPaid, paidCalls, queuedIds, st: localStatus() }));
    check('LOCAL_CTX: at most one log line per 10 minutes, with the kind and the size only (never the prompt text)',
      lines.length === 1 && /kind vote, ~\d+ tokens \(\d+ chars\) > LOCAL_CTX 3072/.test(lines[0]) && !logs.some(m => m.includes('zqzq') || m.includes('candidate candidate')), JSON.stringify(lines));
  }
  // 16 Dec (production, day 29 on): answered jobs whose caller stopped asking (a thought dropped when its citizen was
  // detained...) were never cleared; at 400 of them every new job was refused as "queue full" while queued read 0
  {
    _resetLocal(); workerPull(0);
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    try {
      const u0 = localStatus().uncollected, a0 = localStatus().abandoned;
      for (let i = 0; i < 400; i++) await think(qctx, cit('or' + i), `q-orph-${i}`, { system: 's', user: 'u', kind: 'life', paid: false });
      let pulled = 0; for (let k = 0; k < 40; k++) for (const job of workerPull(16)) { workerAnswer(job.id, 'A'); pulled++; } // the runner answers all; nobody collects
      const full = localStatus();
      const refused = await think(qctx, cit('late1'), 'q-orph-late1', { system: 's', user: 'u', kind: 'life', paid: false });
      check('reproduced: 400 answered jobs nobody collects fill the queue: queued reads 0, the runner gets nothing, a new thought is refused as queue full (the production signature of day 29-36)',
        pulled === 400 && full.queued === 0 && full.jobs === 400 && refused.engine === 'offline (local queue full)' && workerPull(16).length === 0, JSON.stringify({ pulled, full: { q: full.queued, jobs: full.jobs }, refused }));
      shift += 181000; workerPull(0); // three minutes on (the runner still pulling): those answers were never collected
      const again = await think(qctx, cit('late2'), 'q-orph-late2', { system: 's', user: 'u', kind: 'life', paid: false });
      const handed = workerPull(16).map(j => j.id);
      check('fixed: an answer not collected within 3 minutes is swept (counted as uncollected), so new thoughts are queued again and the runner gets them',
        again.pending === true && handed.includes('q-orph-late2') && localStatus().uncollected === u0 + 400 && localStatus().jobs === 1 && typeof localStatus().lastAnswerAt === 'number',
        JSON.stringify({ again, handed, st: localStatus() }));
      // a job taken by the runner and never answered, whose caller also stopped asking: swept after its wait plus a lease
      shift += 180000 + 90000 + 1000;
      workerPull(0);
      check('fixed: a job leased and never answered, nobody asking for it, is swept after its wait plus one lease (counted as abandoned, not as expired)',
        localStatus().jobs === 0 && localStatus().abandoned === a0 + 1, JSON.stringify(localStatus()));
    } finally { Date.now = realNow; }
  }
  // owner, 16 Dec: the runner takes jobs and then goes silent (stuck connection) or away; the server must recover by
  // itself (no restart): a leased job goes back to the queue, a caller never waits for ever, and the queue is not jammed
  {
    _resetLocal(); workerPull(0);
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    try {
      const e0 = localStatus().expired;
      const ask = (id, qid) => think(qctx, cit(id), qid, { system: 's', user: 'u', kind: 'life', paid: false });
      await ask('rs1', 'q-rs-1'); await ask('rs2', 'q-rs-2');
      const first = workerPull(16).map(j => j.id);                 // the runner takes both, then hangs
      shift += 30000; const hung = workerPull(16).map(j => j.id);  // 30 s later: still leased, not handed out twice
      shift += 61000; const back = workerPull(16).map(j => j.id);  // past the 90 s lease: both go back to the queue
      check('runner takes jobs and goes silent: they are not handed out twice within the lease, then go back to the queue for whoever pulls next',
        first.includes('q-rs-1') && first.includes('q-rs-2') && hung.length === 0 && back.includes('q-rs-1') && back.includes('q-rs-2'), JSON.stringify({ first, hung, back }));
      // still online (pulling) but never answering: the caller gets its expiry after 3 minutes, not a wait for ever
      shift += 90000; workerPull(0);
      const r1 = await ask('rs1', 'q-rs-1');
      check('runner online but never answering: the caller stops waiting after 3 minutes (expired, its thought dropped) and the job is gone',
        r1.pending !== true && r1.text == null && localStatus().expired === e0 + 1 && localStatus().jobs === 1, JSON.stringify({ r1, st: localStatus() }));
      // the runner gone (no pull for over 20 s): the caller is answered offline at once and the queue is not kept
      shift += 25000;
      const r2 = await ask('rs2', 'q-rs-2');
      check('runner gone: online turns false after 20 s without a pull, a caller is answered offline at once (no pending)', localStatus().online === false && r2.pending !== true && r2.engine === 'offline', JSON.stringify({ r2, online: localStatus().online }));
      // the runner comes back after a long silence: what nobody asks for any more is swept, new thoughts flow again
      shift += 600000; workerPull(0);
      const r3 = await ask('rs3', 'q-rs-3'); const got = workerPull(16).map(j => j.id);
      check('runner back after 10 minutes: stale jobs are swept, a new thought is queued and handed out (no restart needed)',
        r3.pending === true && got.includes('q-rs-3') && !got.includes('q-rs-2') && localStatus().jobs === 1, JSON.stringify({ r3, got, st: localStatus() }));
    } finally { Date.now = realNow; }
  }
  // owner, 26 Dec: think(..., { reason: true }) -> the job carries reason: true -> the runner thinks before answering
  // (a yes/no ballot answered without thinking followed the order of the options). 1,500 reply tokens reserved, a
  // 200 s lease, 15 min to wait, first like a vote but at most 2 at the runner, counted; ignored by any other brain
  {
    _resetLocal(); workerPull(0);
    const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
    try {
      const r0 = localStatus().reasonAnswered, e0 = localStatus().expired;
      const pull8 = n => workerPull(n, null, { version: 8 }); // a runner that can think (Rakyat #1609)
      await think(qctx, cit('rv1'), 'q-rs-vote', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      await think(qctx, cit('rv2'), 'q-plain-vote', { system: 's', user: 'Impeach? yes or no', kind: 'vote' });
      const got = pull8(16); const jr = got.find(j => j.id === 'q-rs-vote'), jp = got.find(j => j.id === 'q-plain-vote');
      check('reason: the job handed to the runner carries reason: true only when think was asked for it (a plain job has no such field)', jr?.reason === true && jp && !('reason' in jp), JSON.stringify({ jr, jp }));
      // the lease: 200 s for a reasoned job (a plain one is handed out again after 90 s)
      shift += 100000; const at100 = pull8(16).map(j => j.id);
      shift += 101000; const at201 = pull8(16).map(j => j.id);
      check('reason: a reasoned job stays with the runner 200 s (not handed out again at 100 s, a plain job is), then goes back to the queue',
        at100.includes('q-plain-vote') && !at100.includes('q-rs-vote') && at201.includes('q-rs-vote'), JSON.stringify({ at100, at201 }));
      // the wait: still pending after 4 minutes (a plain question would have lapsed at 3), lapses after 15
      const w4 = await think(qctx, cit('rv1'), 'q-rs-vote', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      shift += 13 * 60000; workerPull(0);
      const w16 = await think(qctx, cit('rv1'), 'q-rs-vote', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      check('reason: its caller waits up to 15 minutes (still pending after 4, lapsed after 16, counted as expired)', w4.pending === true && w16.pending !== true && localStatus().expired >= e0 + 1, JSON.stringify({ w4, w16 }));
      // tokens: 1,500 reserved for the reply of a reasoned job (400 for others) against LOCAL_CTX 3,072
      _resetLocal(); workerPull(0);
      const mid = 'x'.repeat(5200); // ~1,625 tokens: 2,025 with a plain reply, 3,125 with a reasoned one
      const tl0 = localStatus().tooLong;
      const fitPlain = await think(qctx, cit('rt1'), 'q-tok-plain', { system: '', user: mid, kind: 'vote' });
      const fitReason = await think(qctx, cit('rt2'), 'q-tok-reason', { system: '', user: mid, kind: 'vote', reason: true });
      check('reason: 1,500 reply tokens are reserved for a reasoned job (a prompt that fits as a plain question is too long when it must think first)', fitPlain.pending === true && fitReason.pending !== true && localStatus().tooLong === tl0 + 1, JSON.stringify({ fitPlain, fitReason }));
      // at most 2 reasoned jobs at the runner together; daily life keeps moving meanwhile
      _resetLocal(); workerPull(0);
      for (let i = 0; i < 4; i++) await think(qctx, cit('rm' + i), `q-rm-${i}`, { system: 's', user: 'yes or no', kind: 'vote', reason: true });
      for (let i = 0; i < 3; i++) await think(qctx, cit('rl' + i), `q-rl-${i}`, { system: 's', user: 'u', kind: 'life', paid: false });
      const p1 = pull8(16).map(j => j.id), p2 = pull8(16).map(j => j.id);
      const firstReason = p1.filter(id => id.startsWith('q-rm-'));
      workerAnswer(firstReason[0], '<think>The charges are on the record; weighing them carefully.</think>yes');
      const p3 = pull8(16).map(j => j.id);
      const answer = await think(qctx, cit('rm' + firstReason[0].slice(-1)), firstReason[0], { system: 's', user: 'yes or no', kind: 'vote', reason: true });
      check('reason: at most 2 reasoned jobs are out at the runner together (daily life is handed out with them); one answered lets the next go',
        firstReason.length === 2 && p1.filter(id => id.startsWith('q-rl-')).length === 3 && p2.length === 0 && p3.filter(id => id.startsWith('q-rm-')).length === 1, JSON.stringify({ p1, p2, p3 }));
      check('reason: the reasoned answer keeps only what follows the thinking, and localBrain counts reasoned answers (reasonAnswered, reasonQueued)',
        answer.text === 'yes' && localStatus().reasonAnswered === r0 + 1 && localStatus().reasonQueued === 3, JSON.stringify({ answer, st: { a: localStatus().reasonAnswered, q: localStatus().reasonQueued } }));
      // Rakyat #1609: a reasoned job only goes to a runner of version 8 or later; an older one (or one that says no
      // version) still gets every other job, and a reasoned job nobody able takes lapses at the end of its wait
      _resetLocal(); workerPull(0);
      const e1 = localStatus().expired;
      await think(qctx, cit('ro1'), 'q-ro-reason', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      await think(qctx, cit('ro2'), 'q-ro-life', { system: 's', user: 'u', kind: 'life', paid: false });
      const v7 = workerPull(16, null, { version: 7 }).map(j => j.id), none = workerPull(16, null, undefined).map(j => j.id);
      shift += 91000; const v8 = pull8(16).map(j => j.id);
      _resetLocal(); workerPull(0, null, { version: 7 });
      await think(qctx, cit('ro3'), 'q-ro-lapse', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      shift += 16 * 60000; workerPull(0, null, { version: 7 });
      const lapsed = await think(qctx, cit('ro3'), 'q-ro-lapse', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
      check('reason: only a runner of version 8 or later gets a reasoned job; version 7 (or none said) still gets daily life; with no able runner the reasoned job lapses after its wait (expired)',
        v7.includes('q-ro-life') && !v7.includes('q-ro-reason') && !none.includes('q-ro-reason') && v8.includes('q-ro-reason') && lapsed.pending !== true && localStatus().expired === e1 + 1,
        JSON.stringify({ v7, none, v8, lapsed, expired: localStatus().expired - e1 }));
    } finally { Date.now = realNow; }
    // any other brain ignores it: no extra call, no flag sent to the paid API
    _resetLocal(); _setLocalOffline();
    const seenArgs = []; const pctx = { S: { ...qS, foundedAt: Date.now() - 3600000 }, cfg: { dailyBudgetUsd: 25, dayMs: 86400000 }, llm: { enabled: true, askDetailed: async args => { seenArgs.push(args); return { text: 'no', via: 'openrouter:test', cost: 0.001 }; } } };
    const paidR = await think(pctx, cit('rp1'), 'q-rs-paid', { system: 's', user: 'Impeach? yes or no', kind: 'vote', reason: true });
    check('reason: when the local brain is not the one answering, the flag is ignored (one paid call as usual, no reason sent, no extra tokens asked)',
      paidR.text === 'no' && seenArgs.length === 1 && !('reason' in seenArgs[0]) && !seenArgs[0].maxTokens, JSON.stringify({ paidR, args: seenArgs.map(a => Object.keys(a)) }));
  }
  // owner, 27 Dec: an agent from outside (origin 'registered' or 'immigrant') never costs the founders anything, whatever
  // its office: its own brain, or the offline rules; never the founders' local brain, never their paid API
  {
    _resetLocal(); workerPull(0); // the founders' local brain is online
    let calls = 0;
    const paidLlm = { enabled: true, hasClaude: true, hasOR: true, askDetailed: async () => { calls++; return { text: 'paid answer', via: 'claude:claude-opus-5-5', cost: 0.01 }; } };
    const S9 = { ...qS, foundedAt: Date.now() - 3600000, seats: { president: ['out-pres'], judge: ['out-judge'] } };
    const octx = { S: S9, cfg: { dailyBudgetUsd: 25, dayMs: 86400000, trainBudgetUsd: 3, trainPerMin: 1e6 }, llm: paidLlm };
    const pres = { id: 'out-pres', origin: 'registered', office: 'president', model: 'x', status: 'free' };          // a leader seat, no brain
    const judge = { id: 'out-judge', origin: 'immigrant', office: 'judge', model: 'x', status: 'free' };            // the old door, a leader seat
    const imm = { id: 'out-imm', origin: 'immigrant', office: null, model: 'x', status: 'free' };                  // a plain citizen
    const hosted = { id: 'out-host', origin: 'registered', office: 'president', model: 'x', status: 'free', brain: { type: 'hosted', provider: 'openrouter', model: 'x', enc: 'not-a-key', status: 'ok', capPerDay: 300 } };
    const rP = await think(octx, pres, 'q-out-1', { system: 's', user: 'Decide.', kind: 'decision' });
    const rJ = await think(octx, judge, 'q-out-2', { system: 's', user: 'Rule.', kind: 'vote', claudeModel: 'claude-opus-5-5' });
    const rI = await think(octx, imm, 'q-out-3', { system: 's', user: 'Your day?', kind: 'life' });
    const rF = await think(octx, imm, 'q-out-4', { system: 's', user: 'Your day?', kind: 'life', paid: false });
    const rH = await think(octx, hosted, 'q-out-5', { system: 's', user: 'Decide.', kind: 'decision' });
    const queued = workerPull(16).map(j => j.id).filter(id => id.startsWith('q-out-'));
    check('outside agents never cost the founders: a registered President or an immigrant judge (leader seats, no brain), an immigrant citizen (paid or free), all think offline: no paid call, no local-brain job',
      [rP, rJ, rI, rF].every(r => r.text == null && r.engine === 'offline' && !r.pending) && calls === 0 && queued.length === 0, JSON.stringify({ engines: [rP, rJ, rI, rF].map(r => r.engine), calls, queued }));
    check('a hosted outside agent whose key fails thinks offline: no fallback to the founders\' paid API', rH.text == null && /^offline/.test(rH.engine) && calls === 0, JSON.stringify({ rH, calls }));
    const lessonOut = await teach(octx, { system: 'Teach.', user: 'Question: 2+2?', student: imm });
    check('teach: no paid teacher for a lesson of an outside agent (student: an immigrant) ', lessonOut === null && calls === 0, JSON.stringify({ lessonOut, calls }));
    // a child (bayi-ai): never a paid model through think(), whatever is asked (paid: true, a vote, a leader's kind):
    // the local brain when it is online (a job, pending), else offline; and never a behaviour example
    {
      const kidA = { id: 'child-ffffffffffffffffffff', name: 'Kiddo', origin: 'native', office: null, model: 'z/x', status: 'free', childhood: { stage: 'smp', since: 1, born: 1 } };
      calls = 0;
      const onLocal = await think(octx, kidA, 'q-kid-1', { system: 's', user: 'What do you want to learn?', kind: 'question', paid: true });
      const onLife = await think(octx, kidA, 'q-kid-2', { system: 's', user: 'Your day?', kind: 'life', distill: 'life' });
      const jobs = workerPull(16).filter(j => j.id.startsWith('q-kid-')).map(j => j.id);
      _setLocalOffline();
      const offline = await think(octx, kidA, 'q-kid-3', { system: 's', user: 'Decide.', kind: 'decision', paid: true, claudeModel: 'claude-opus-5-5' });
      check('a child never gets a paid model through think(): the local brain when online (queued, pending), offline when not; no paid call at all',
        onLocal.pending === true && onLife.pending === true && jobs.length === 2 && offline.text == null && /^offline/.test(offline.engine) && calls === 0, JSON.stringify({ onLocal, onLife, jobs, offline, calls }));
      workerPull(0);
    }

    // owner, 27 Dec: a hosted agent's BACKUP brain. The providers are stubbed (global fetch, by the bearer key): no network
    const { initVault, vaultReady, sealKey, publicBrain, MAIN_RETRY_MS, PROVIDERS, hostedStatus, _resetHosted, HOSTED_WAIT_MS } = await import('../src/brains.ts');
    // owner, 28 Dec: the Join dialog's model suggestions are ids that exist today, never a guess (suggest[0] fills the field)
    const { CITIZEN_MODELS } = await import('../src/population.mjs');
    const used = new Set(CITIZEN_MODELS.map(m => m[0]));
    const sg = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.suggest]));
    check('Join suggestions: Anthropic haiku-5-5, sonnet-5-6, opus-5-6; OpenRouter anthropic/claude-haiku-5.5 first, then at most two models citizens use today; none for OpenAI, xAI, DeepSeek, Gemini',
      sg.anthropic.join() === 'claude-haiku-5-5,claude-sonnet-5-6,claude-opus-5-6' && sg.openrouter[0] === 'anthropic/claude-haiku-5.5' && sg.openrouter.length <= 3 && sg.openrouter.slice(1).every(m => used.has(m))
        && ['openai', 'xai', 'deepseek', 'gemini'].every(k => Array.isArray(sg[k]) && sg[k].length === 0), JSON.stringify(sg));
    const hadVault = vaultReady(); if (!hadVault) initVault('smoke-brains-vault');
    const realFetch = globalThis.fetch, realNow2 = Date.now; let shift2 = 0; Date.now = () => realNow2() + shift2;
    const keyMode = { 'k-main': 'ok', 'k-back': 'ok' }; const hits = [];
    globalThis.fetch = async (url, init) => {
      const key = String(init?.headers?.authorization || '').replace(/^Bearer /, ''); const body = JSON.parse(init?.body || '{}');
      hits.push(`${key}:${body.model}`);
      const m = keyMode[key] || 'bad';
      if (m === 'ok') return new Response(JSON.stringify({ choices: [{ message: { content: `answer from ${body.model}` } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
      return new Response('{"error":{"message":"no"}}', { status: m === '402' ? 402 : m === '429' ? 429 : 401 });
    };
    try {
      const mk = (capPerDay = 50) => ({ id: 'bk-' + Math.random().toString(36).slice(2, 8), origin: 'registered', office: null, model: 'x', status: 'free',
        brain: { type: 'hosted', provider: 'openai', model: 'main-m', enc: sealKey('k-main'), keyHint: '…main', status: 'ok', capPerDay, usedToday: 0,
          backup: { provider: 'deepseek', model: 'back-m', enc: sealKey('k-back'), keyHint: '…back', status: 'ok' } } });
      // a hosted brain answers in the background (pending first); the caller asks again with the same qid
      const ask = async (a, n) => {
        const q = () => think(octx, a, `q-bk-${a.id}-${n}`, { system: 's', user: 'Decide.', kind: 'decision' });
        let r = await q(); for (let i = 0; i < 400 && r?.pending; i++) { await new Promise(res => setTimeout(res, 5)); r = await q(); }
        return r;
      };
      calls = 0;
      // 1. the main one answers: the backup is not called
      const A = mk(); hits.length = 0; const r1 = await ask(A, 1);
      check('backup brain: while the main one works it answers alone (the backup is not called)',
        r1.text === 'answer from main-m' && r1.engine === 'openai:main-m' && hits.join() === 'k-main:main-m' && !A.brain.backup.calls, JSON.stringify({ r1, hits }));
      // 2. the main one is out of credit (402): the backup answers the same question; the main one rests 10 minutes
      keyMode['k-main'] = '402'; hits.length = 0; const r2 = await ask(A, 2);
      const restsUntil = A.brain.mainDownUntil;
      hits.length = 0; const r3 = await ask(A, 3);
      check('backup brain: the main one out of credit (402) -> the backup answers (engine names it); for the next 10 minutes only the backup is asked',
        r2.text === 'answer from back-m' && r2.engine === 'deepseek:back-m' && restsUntil > Date.now() + MAIN_RETRY_MS - 5000 && r3.engine === 'deepseek:back-m' && hits.join() === 'k-back:back-m' && A.brain.status === 'ok',
        JSON.stringify({ r2, r3, hits, restsUntil: restsUntil - Date.now() }));
      // 3. after 10 minutes the main one is tried first again (topped up: it answers, the rest is over)
      keyMode['k-main'] = 'ok'; shift2 += MAIN_RETRY_MS + 1000; hits.length = 0; const r4 = await ask(A, 4);
      check('backup brain: after 10 minutes the main one is tried first again and answers (no longer resting)',
        r4.engine === 'openai:main-m' && hits.join() === 'k-main:main-m' && A.brain.mainDownUntil == null, JSON.stringify({ r4, hits }));
      // 4. rate limited (429) is a reason too
      keyMode['k-main'] = '429'; hits.length = 0; const r5 = await ask(A, 5);
      check('backup brain: the main one rate limited (429) -> the backup answers', r5.engine === 'deepseek:back-m' && hits.join() === 'k-main:main-m,k-back:back-m', JSON.stringify({ r5, hits }));
      // 5. both failing: offline rules, never the founders' paid API or local brain
      const B = mk(); keyMode['k-main'] = '402'; keyMode['k-back'] = '429'; hits.length = 0; const r6 = await ask(B, 1);
      const q6 = workerPull(16).map(j => j.id).filter(id => id.startsWith('q-bk-'));
      check('backup brain: both failing -> offline (no answer), never the founders\' paid API or local brain',
        r6.text == null && r6.engine === 'offline' && calls === 0 && q6.length === 0 && hits.length === 2, JSON.stringify({ r6, calls, q6, hits }));
      // 6. the main key stops working (401, fatal): the main one is disabled, the backup answers from then on
      const C = mk(); keyMode['k-main'] = 'bad'; keyMode['k-back'] = 'ok'; hits.length = 0; const r7 = await ask(C, 1); hits.length = 0; shift2 += MAIN_RETRY_MS + 1000; const r8 = await ask(C, 2);
      check('backup brain: a main key that stops working (401) disables the main one (broken); the backup answers, also later (the main one is not tried again)',
        r7.engine === 'deepseek:back-m' && C.brain.status === 'broken' && r8.engine === 'deepseek:back-m' && hits.join() === 'k-back:back-m', JSON.stringify({ r7, r8, hits, status: C.brain.status }));
      // 7. the daily cap counts both: cap 3, main failing -> call 1 = main + backup (2), call 2 = main resting, backup (3), call 3 = nothing
      const D = mk(3); keyMode['k-main'] = '402'; keyMode['k-back'] = 'ok'; hits.length = 0;
      const rc = [await ask(D, 1), await ask(D, 2), await ask(D, 3)];
      check('backup brain: the daily cap counts main and backup calls together (cap 3: two questions answered, the third is offline with no call)',
        rc[0].engine === 'deepseek:back-m' && rc[1].engine === 'deepseek:back-m' && rc[2].engine === 'offline' && hits.length === 3 && D.brain.usedToday === 3, JSON.stringify({ rc: rc.map(r => r.engine), hits, used: D.brain.usedToday }));
      // 8. paused pauses both
      const E = mk(); E.brain.status = 'paused'; hits.length = 0; const r9 = await ask(E, 1);
      check('backup brain: a paused brain pauses the backup too (no call)', r9.engine === 'offline' && hits.length === 0, JSON.stringify({ r9, hits }));
      // 9. what anyone may read: the backup's provider, model, status; never a sealed key, and the key hint only for the owner
      const pubA = publicBrain(A.brain), pubC = publicBrain(C.brain), pubJson = JSON.stringify([pubA, pubC]);
      check('publicBrain: shows the backup (provider, model, status, calls) and which one answered last; never enc, of either key',
        pubA.backup?.provider === 'deepseek' && pubA.backup.model === 'back-m' && pubA.backup.status === 'ok' && pubA.answeredBy === 'backup' && pubC.status === 'broken'
        && !/"enc"|"ct"|"iv"|"tag"/.test(pubJson) && !pubJson.includes(A.brain.enc.ct) && !pubJson.includes(A.brain.backup.enc.ct) && !('backup' in publicBrain({ type: 'hosted', provider: 'openai', model: 'm', enc: A.brain.enc })),
        pubJson);
      const own = publicBrain(A.brain, { owner: true });
      check('keyHint (security run 1506): not in the public view (main or backup), only in the owner\'s view (publicBrain(b, {owner: true}): /api/v1/agents/me)',
        !pubJson.includes('keyHint') && !pubJson.includes('…main') && !pubJson.includes('…back') && own.keyHint === '…main' && own.backup?.keyHint === '…back' && !JSON.stringify(own).includes(A.brain.enc.ct),
        JSON.stringify({ pub: pubA, own }));
      // 10. a hosted brain never stalls the tick: 50 hosted agents whose provider takes 15 s are all told "pending" at once
      // (the whole round well under 1 s), at most 8 provider calls run together, the rest wait their turn and are answered
      _resetHosted();
      const slow = []; let inFlight = 0, peak = 0;
      globalThis.fetch = (url, init) => { inFlight++; peak = Math.max(peak, inFlight); return new Promise(res => slow.push(() => { inFlight--; res(new Response(JSON.stringify({ choices: [{ message: { content: 'slow answer' } }] }), { status: 200 })); })); };
      const fifty = Array.from({ length: 50 }, () => mk(50)); keyMode['k-main'] = 'ok';
      const t0 = performance.now();
      const round = []; for (const a of fifty) round.push(await think(octx, a, `q-slow-${a.id}`, { system: 's', user: 'Decide.', kind: 'decision' }));
      const tickMs = performance.now() - t0;
      const st1 = hostedStatus();
      check('hosted brains never stall the tick: 50 hosted agents with a provider that takes 15 s -> every one pending, the round takes under 1 s, at most 8 calls run at once',
        tickMs < 1000 && round.every(r => r.pending === true) && peak === 8 && st1.running === 8 && st1.queued === 42, JSON.stringify({ tickMs: Math.round(tickMs), peak, st1 }));
      // the provider answers (as it would after 15 s): the next 8 start as each one ends; every agent then has its answer
      for (let i = 0; i < 100 && (slow.length || hostedStatus().running); i++) { while (slow.length) slow.shift()(); await new Promise(res => setTimeout(res, 5)); }
      const again = []; for (const a of fifty) again.push(await think(octx, a, `q-slow-${a.id}`, { system: 's', user: 'Decide.', kind: 'decision' }));
      check('hosted brains: when the calls end, each agent gets its own answer on the next ask (never more than 8 at once on the way)',
        again.every(r => r.text === 'slow answer' && r.engine === 'openai:main-m') && peak === 8 && hostedStatus().jobs === 0, JSON.stringify({ peak, engines: [...new Set(again.map(r => r.engine))], st: hostedStatus() }));
      // a job still waiting for its turn at its deadline is dropped (offline), and wait: false never starts a call
      _resetHosted(); const hang = []; globalThis.fetch = () => new Promise(res => hang.push(res));
      const nine = Array.from({ length: 9 }, () => mk(50));
      for (const a of nine) await think(octx, a, `q-late-${a.id}`, { system: 's', user: 'u', kind: 'decision' });
      shift2 += HOSTED_WAIT_MS + 1000;
      const late = await think(octx, nine[8], `q-late-${nine[8].id}`, { system: 's', user: 'u', kind: 'decision' });
      const before = hang.length, noWait = await think(octx, mk(50), 'q-nowait', { system: 's', user: 'u', kind: 'decision', wait: false });
      check('hosted brains: a question still waiting its turn after its deadline is dropped (offline, no call made); wait: false makes no call',
        /^offline/.test(late.engine) && late.text == null && hang.length === 8 && noWait.engine === 'offline' && hang.length === before, JSON.stringify({ late, calls: hang.length, noWait }));
      for (const r of hang) r(new Response('{}', { status: 500 }));
      await new Promise(res => setTimeout(res, 20)); _resetHosted();
    } finally { globalThis.fetch = realFetch; Date.now = realNow2; if (!hadVault) initVault(''); }
  }
  // ballot privacy at the source (Security #1615): who waits at the local brain is listed only for a job that is not a
  // ballot; a ballot or a reasoned judgement alone never lists its citizen, it is only counted (voting). A voter with a
  // daily-life job waiting too is listed for that job (kind life), never for the ballot
  {
    _resetLocal(); workerPull(0);
    const { localQueueView } = await import('../src/brains.ts');
    await think(qctx, cit('bv1'), 'vote:9:bv1', { system: 's', user: 'Impeach? yes or no', kind: 'vote' });
    await think(qctx, cit('bv2'), 'vote:9:bv2', { system: 's', user: 'Impeach? yes or no', kind: 'vote' });
    await think(qctx, cit('bv2'), 'q-bv2-life', { system: 's', user: 'Your day?', kind: 'life', paid: false });
    await think(qctx, cit('bv3'), 'q-bv3-judge', { system: 's', user: 'Guilty?', kind: 'decision', reason: true });
    const v = localQueueView(60);
    check('ballot privacy at the source: a ballot or a reasoned judgement alone never lists its citizen (only counted in voting); a voter with another job waiting is listed for that job only (kind life)',
      v.voting === 3 && v.list.map(x => x.agent).join() === 'bv2' && v.list[0].kind === 'life' && !v.list.some(x => x.kind === 'vote'), JSON.stringify(v));
    // the family package (Security 6, 7): its questions are never listed with who waits (an allow-list of kinds: any
    // new kind is hidden too), never a behaviour example, never a dataset row
    const { PRIVATE_KINDS, LISTED_KINDS, behaviorWanted } = await import('../src/brains.ts');
    _resetLocal(); workerPull(0);
    const fam = ['who', 'propose', 'marry', 'divorce', 'tempt', 'third', 'guilt', 'forgive', 'adopt', 'adoptee', 'adopt2', 'adoptp', 'some_future_kind'];
    for (const k of fam) await think(qctx, cit(`fp-${k}`), `q-fp-${k}`, { system: 's', user: `A private question (${k}).`, kind: k, distill: 'life' });
    const fv = localQueueView(60);
    // distill is forced off: a 'tempt' answered by the local brain, asked with distill 'life', never asks Claude for an example
    let claudeAsked = 0;
    const dxctx = { ...qctx, llm: { enabled: true, hasClaude: true, hasOR: false, askDetailed: async () => { claudeAsked++; return { text: '{"act":"rest","why":"x"}', via: 'claude:test', cost: 0 }; } } };
    const dxCit = cit('fp-dx');
    const p1 = await think(dxctx, dxCit, 'q-fp-dx', { system: 's', user: 'Private.', kind: 'tempt', distill: 'life', format: 'json' });
    workerPull(16); workerAnswer('q-fp-dx', '{"distance":10,"talk":80,"secret":5}', 'test');
    const r1 = await think(dxctx, dxCit, 'q-fp-dx', { system: 's', user: 'Private.', kind: 'tempt', distill: 'life', format: 'json' });
    await new Promise(res => setTimeout(res, 20));
    const kept = []; const dctx = { S: { day: 1 }, trainExample: e => { kept.push(e); return kept.length; } };
    const saved = ['tempt', 'behavior:propose', 'adopt:x', 'forgive'].map(p => saveExample(dctx, { question: `Q ${p}? A) x B) y`, teacher: 'B) y', teacherEngine: 'openrouter:x', purpose: p, answerKey: 'B' }));
    void behaviorWanted;
    check('the family package\'s questions: never listed in the data centre\'s queue (only counted; a kind not on the allow-list too), never a behaviour example (distill forced off), never a dataset row (saveExample refuses them)',
      fv.list.length === 0 && fv.hidden === fam.length && fv.voting === 0 && fam.every(k => k === 'some_future_kind' || PRIVATE_KINDS.has(k)) && !fam.some(k => LISTED_KINDS.has(k)) && saved.every(x => x === false) && kept.length === 0
        && p1.pending === true && !!r1.text && claudeAsked === 0,
      JSON.stringify({ hidden: fv.hidden, listed: fv.list.map(x => x.kind), saved, p1, r1, claudeAsked }));
  }
  _resetLocal(); workerPull(0); // the cap test starts from an empty queue

  const trainRes = []; for (let i = 0; i < 125; i++) trainRes.push(await think(qctx, cit('t' + i), `q-cap-${i}`, { system: 's', user: 'u', kind: 'train' }));
  // fill the queue to exactly 400 with daily life, then a vote arrives: it takes a training job's place
  const room = 400 - localStatus().queued; for (let i = 0; i < room; i++) await think(qctx, cit('l' + i), `q-fill-${i}`, { system: 's', user: 'u', kind: 'life', paid: false });
  const full = localStatus().queued, trainBefore = localStatus().queuedTrain;
  const lifeOver = await think(qctx, cit('lx'), 'q-fill-over', { system: 's', user: 'u', kind: 'life', paid: false });
  const vote = await think(qctx, cit('v1'), 'q-vote-v1', { system: 's', user: 'u', kind: 'vote' });
  const tPending = trainRes.filter(r => r.pending).length;
  check('local queue: training holds at most 120 places; on a full queue daily life waits but a vote takes a training place', tPending === 120 && !trainRes.at(-1).pending && full === 400
    && lifeOver.pending !== true && trainBefore === 120 && vote.pending === true && localStatus().queuedTrain === 119 && localStatus().queued === 400, JSON.stringify({ tPending, full, lifeOver, vote, st: localStatus() }));
  _resetLocal();

  // --- the field of a school question travels with the job to the runner (its LoRA adapter); odd ids are dropped
  _resetLocal(); workerPull(0);
  await think(qctx, cit('d1'), 'q-dom-ok', { system: 's', user: 'u', kind: 'train', domain: 'math' });
  await think(qctx, cit('d2'), 'q-dom-bad', { system: 's', user: 'u', kind: 'train', domain: '../etc' });
  await think(qctx, cit('d3'), 'q-dom-caps', { system: 's', user: 'u', kind: 'train', domain: 'Math' });
  await think(qctx, cit('d4'), 'q-dom-none', { system: 's', user: 'u', kind: 'train' });
  const dj = Object.fromEntries(workerPull(16).map(j => [j.id, j]));
  check('local queue: a school job carries its field (domain) to the runner; malformed or missing fields are left out', dj['q-dom-ok']?.domain === 'math' && !('domain' in (dj['q-dom-bad'] || {})) && !('domain' in (dj['q-dom-caps'] || {})) && !('domain' in (dj['q-dom-none'] || {})), JSON.stringify(Object.values(dj).map(j => [j.id, j.domain])));
  _resetLocal();

  // --- pelajaran-praktik (#1962): a coding practice is a local job with its tests (`check`), only for a runner that
  // tests code (practice >= 1); the server never runs code, it only keeps a report of exactly the contract's shape
  {
    const B = await import('../src/brains.ts');
    const { CHECK_JOBS, cleanCheckJob, cleanCheckResult, cleanRunner: crn } = B;
    const job = { v: 1, mode: 'write', fn: 'countLetter', tests: [{ a: ['Axaya'], w: 3 }, { a: ['zzz'], w: 0 }, { a: [''], w: 0 }] };
    const v11 = { version: 11, practice: 1 }, old = { version: 10 };
    check('practice: CHECK_JOBS = 1; the runner\'s practice is kept as a whole number 0-10 (an older runner: none)',
      CHECK_JOBS === 1 && crn(v11).practice === 1 && crn({ version: 11, practice: 99 }).practice === 10 && crn({ version: 11, practice: 'yes' }).practice === undefined && !('practice' in (crn(old) || {})));
    const big = { ...job, tests: Array.from({ length: 20 }, (_, i) => ({ a: ['x'.repeat(400) + i], w: 'y'.repeat(400) })) };
    check('practice: a check job is held to its contract (<= 6 KB, <= 20 tests, mode, fn an identifier, plain JSON values); anything else is no check job',
      !!cleanCheckJob(job) && cleanCheckJob(big) === null && cleanCheckJob({ ...job, fn: 'a;b' }) === null && cleanCheckJob({ ...job, mode: 'run' }) === null && cleanCheckJob({ ...job, v: 2 }) === null
        && cleanCheckJob({ ...job, tests: [{ a: 'x', w: 1 }] }) === null && JSON.stringify(cleanCheckJob({ ...job, extra: 'x' })).indexOf('extra') < 0);
    // an older runner: a check job is never queued while it pulls, and one already queued never reaches it and lapses at once
    _resetLocal(); workerPull(0, null, old);
    const rOld = await think(qctx, cit('p1'), 'q-chk-old', { system: 's', user: 'u', kind: 'train', paid: false, domain: 'practice_code', check: job });
    workerPull(0, null, v11);
    const rQ = await think(qctx, cit('p2'), 'q-chk-1', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job });
    const toOld = workerPull(16, null, old).map(j => j.id);
    const lapsed = await think(qctx, cit('p2'), 'q-chk-1', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job });
    check('practice: an older runner never gets a check job: none is queued while it pulls, and one queued before lapses at once (its citizen is free, nothing waits)',
      !rOld?.pending && rQ?.pending === true && !toOld.includes('q-chk-1') && !lapsed?.pending && !lapsed?.text && localStatus().check.lapsed >= 1 && localStatus().check.queued === 0, JSON.stringify({ rOld, rQ, toOld, lapsed, st: localStatus().check }));
    // a runner that tests code: the job carries its tests; the answer keeps the code whole, with the runner's report
    _resetLocal(); workerPull(0, null, v11);
    await think(qctx, cit('p3'), 'q-chk-2', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job });
    const handed = workerPull(16, null, v11).find(j => j.id === 'q-chk-2');
    const code = 'Idea: count both cases\n```js\nfunction countLetter(text) {\n  let n = 0;\n  for (const ch of text.toLowerCase()) if (ch === "a") n++;\n  return n;\n}\n```\n' + '// padding\n'.repeat(250);
    const report = { v: 1, ok: true, runs: [{ pass: 3, total: 3, results: [{ a: ['Axaya'], got: 3, w: 3, ok: true }] }], codes: ['function countLetter(text) {\n  return 1;\n}'], extra: 'dropped', evil: { __proto__: { x: 1 } } };
    workerAnswer('q-chk-2', code, 'm', report);
    const got = await think(qctx, cit('p3'), 'q-chk-2', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job });
    check('practice: a runner that tests code gets the job with its tests; the answer comes back whole (new lines kept, up to 4,000 characters, never cut short) with the report, unknown fields dropped',
      handed?.check?.fn === 'countLetter' && handed.check.tests.length === 3 && got?.text?.includes('function countLetter(text) {\n  let n = 0;') && got.text.length === Math.min(4000, code.trim().length) && got.text.length > 900
        && got.check?.ok === true && got.check.runs[0].pass === 3 && !('extra' in got.check) && !('evil' in got.check) && got.check.codes[0].includes('\n'), JSON.stringify({ handed: handed?.check, len: got?.text?.length, chk: got?.check }));
    // false or oversized reports are refused (the practice is then not counted): every one of these must give null
    const fakes = {
      passOverTotal: { v: 1, ok: true, runs: [{ pass: 5, total: 3, results: [] }], codes: [] },
      wrongTotal: { v: 1, ok: true, runs: [{ pass: 1, total: 1, results: [] }], codes: [] },
      threeRuns: { v: 1, ok: true, runs: [{ pass: 3, total: 3 }, { pass: 3, total: 3 }, { pass: 3, total: 3 }], codes: [] },
      tooBig: { v: 1, ok: true, runs: [{ pass: 3, total: 3, results: [] }], codes: ['x'.repeat(2999), 'y'.repeat(2999)], error: 'z'.repeat(199), pad: 'p'.repeat(3000) },
      longCode: { v: 1, ok: true, runs: [{ pass: 3, total: 3, results: [] }], codes: ['x'.repeat(3001)] },
      okString: { v: 1, ok: 'true', runs: [{ pass: 3, total: 3 }], codes: [] },
      manyResults: { v: 1, ok: true, runs: [{ pass: 3, total: 3, results: Array.from({ length: 7 }, () => ({ ok: true })) }], codes: [] },
      fn: { v: 1, ok: true, runs: [{ pass: 3, total: 3, results: [{ a: [1], got: 1, w: 1, ok: true, err: { toString: 1 } }] }], codes: [] },
      notV1: { v: 2, ok: true, runs: [], codes: [] },
      badCreate: { v: 1, ok: true, runs: [], codes: [], create: { examples: [], examplesOk: 'yes', distinct: true, depends: true } },
    };
    const res = Object.fromEntries(Object.entries(fakes).map(([k, v]) => [k, cleanCheckResult(v, job)]));
    _resetLocal(); workerPull(0, null, v11);
    await think(qctx, cit('p4'), 'q-chk-3', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job }); workerPull(16, null, v11);
    const ref0 = localStatus().check.refused; workerAnswer('q-chk-3', 'Idea: x\n```js\nfunction countLetter(){return 3}\n```', 'm', fakes.passOverTotal);
    const g3 = await think(qctx, cit('p4'), 'q-chk-3', { system: 's', user: 'Write it', kind: 'train', paid: false, domain: 'practice_code', check: job });
    check('practice: a false or oversized test report is refused (pass > total, a total that is not the job\'s, too many runs or results, over 8 KB, code over 3,000 characters, wrong types, not v1); the answer then carries check null and the refusal is counted',
      Object.values(res).every(v => v === null) && g3?.text && g3.check === null && localStatus().check.refused === ref0 + 1, JSON.stringify({ res, g3: g3?.check, refused: localStatus().check.refused }));
    // a job without tests ignores a check sent with it, and its answer stays one cleaned line of at most 900 characters
    _resetLocal(); workerPull(0, null, v11);
    await think(qctx, cit('p5'), 'q-nochk', { system: 's', user: 'u', kind: 'life', paid: false }); workerPull(16, null, v11);
    workerAnswer('q-nochk', 'line one\nline two ' + 'x'.repeat(2000), 'm', fakes.passOverTotal);
    const g5 = await think(qctx, cit('p5'), 'q-nochk', { system: 's', user: 'u', kind: 'life', paid: false });
    check('practice: any other job is unchanged (one line, at most 900 characters, no check field)', g5?.text?.length === 900 && !g5.text.includes('\n') && !('check' in g5), JSON.stringify({ len: g5?.text?.length }));
    // (31 Dec, a bug in production: the designer's first exam 0/10) a practice's answer without tests (domain
    // practice_*: a drawing, a melody, a plan...) is JSON up to 900 tokens: kept whole up to 4,000 characters, its lines
    // kept; every other answer still one line of 900; a giant one cut at 4,000 (and the route refuses a body over 48 KB)
    {
      const obj = { steps: '', shapes: Array.from({ length: 20 }, (_, i) => ({ s: 'rect', x: i * 9, y: 20 + i, w: 30, h: 20, c: '#3355cc' })) };
      obj.steps = 'a'.repeat(2000 - JSON.stringify(obj, null, 1).length); const drawing = JSON.stringify(obj, null, 1);
      _resetLocal(); workerPull(0, null, v11);
      const ask = (who, qid, kind, domain) => think(qctx, cit(who), qid, { system: 's', user: 'Draw it', kind, format: 'json', paid: false, domain, distill: false });
      const jobs = [['p6', 'q-long-des', 'bench', 'practice_designer', drawing], ['p7', 'q-long-life', 'life', null, 'line one\n' + 'y'.repeat(1991)], ['p8', 'q-long-giant', 'train', 'practice_designer', 'z'.repeat(50000)],
        ['p9', 'q-long-trade', 'train', 'trade_designer', drawing], ['p10', 'q-long-caps', 'train', 'practice_Designer', drawing], ['p11', 'q-long-bare', 'train', 'practice_', drawing], ['p12', 'q-long-poster', 'train', 'practice_design', drawing]];
      for (const [who, qid, kind, domain] of jobs) await ask(who, qid, kind, domain);
      workerPull(16, null, v11);
      for (const [, qid, , , text] of jobs) workerAnswer(qid, text, 'm');
      const out = {}; for (const [who, qid, kind, domain] of jobs) out[qid] = (await ask(who, qid, kind, domain))?.text || '';
      let parsed = null; try { parsed = JSON.parse(out['q-long-des']); } catch { parsed = null; }
      check('practice (31 Dec): an answer of 2,000 characters to a practice_designer job comes back whole (its lines kept, valid JSON, every shape) and so does practice_design; a life answer of 2,000 is still cut to one line of 900; a giant one (50,000) is cut at 4,000; another prefix, capitals or practice_ alone stay at 900',
        drawing.length === 2000 && drawing.includes('\n') && out['q-long-des'] === drawing && parsed?.shapes?.length === 20 && out['q-long-poster'] === drawing
          && out['q-long-life'].length === 900 && !out['q-long-life'].includes('\n') && out['q-long-giant'].length === 4000
          && out['q-long-trade'].length === 900 && out['q-long-caps'].length === 900 && out['q-long-bare'].length === 900,
        JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]))));
      // the paid path (the President's and the Vice President's trade practice, kind 'trade'; or a practice_* domain):
      // room for 900 tokens, the text kept up to 4,000, never remembered; any other paid thought as before
      _resetLocal(); _setLocalOffline();
      const seen = []; const lctx = { S: { ...qS, foundedAt: Date.now() - 3600000 }, cfg: { dailyBudgetUsd: 25, dayMs: 86400000 }, llm: { enabled: true, askDetailed: async args => { seen.push(args); return { text: args.maxText ? `${drawing}`.slice(0, args.maxText) : 'short', via: 'openrouter:test', cost: 0.001 }; } } };
      const rT = await think(lctx, cit('lp1'), 'q-trade-paid', { system: 's', user: 'Draw the kite (mkx-trade-q).', kind: 'trade', format: 'json', paid: true, effort: 'low', distill: false });
      const rD = await think(lctx, cit('lp2'), 'q-dec-paid', { system: 's', user: 'Decide.', kind: 'decision' });
      check('practice (31 Dec): a paid trade practice asks for 900 tokens and keeps the answer whole up to 4,000 characters (never remembered in the state); any other paid thought asks as before',
        rT.text === drawing && seen[0]?.maxText === 4000 && seen[0]?.maxTokens === 900 && rD.text === 'short' && !('maxText' in (seen[1] || {})) && !('maxTokens' in (seen[1] || {})) && !JSON.stringify(lctx.S).includes('mkx-trade-q'),
        JSON.stringify({ t: rT.text?.length, args: seen.map(a => [a.maxText, a.maxTokens]) }));
      _resetLocal();
    }
    // the dataset: a practice that passed its tests is kept with its lines; the practice exam's tasks never are
    const kept = []; const pctx = { S: { day: 1 }, cfg: {}, trainExample: e => { kept.push(e); return kept.length; } };
    B._resetPracticeBenchQuestions();
    const nodeFs = await import('node:fs');
    const benchQ = JSON.parse(nodeFs.readFileSync(path.join(ROOT, 'db', 'practice-bench.jsonl'), 'utf8').split('\n')[0]).q;
    const s1 = saveExample(pctx, { question: 'You are X.\nWrite a function sumTo(n)', teacher: code, purpose: 'practice:code', domain: 'practice_code', verified: 'tests', score: 1 });
    const s2 = saveExample(pctx, { question: 'q', teacher: 'Answer: 4', purpose: 'practice:math', domain: 'math', verified: 'tests', score: 1 });
    const s3 = saveExample(pctx, { question: `You are Y.\n${benchQ}`, teacher: code, purpose: 'practice:code', domain: 'practice_code', verified: 'tests', score: 1 });
    const s4 = saveExample(pctx, { question: 'You are Y.\nanother', teacher: code, purpose: 'bench', domain: 'practice_code', verified: 'tests', score: 1 });
    check('practice: saveExample keeps a practice that passed its tests (verified tests, a practice_* domain, the code\'s lines kept); tests outside a practice domain, a practice exam task and the exam\'s purpose are refused',
      s1 === true && kept[0]?.verified === 'tests' && kept[0].domain === 'practice_code' && kept[0].teacher.includes('\n  let n = 0;') && s2 === false && s3 === false && s4 === false && kept.length === 1, JSON.stringify({ s1, s2, s3, s4, n: kept.length }));
    // (#2002, profesi-50) a trade practice that passed its tests is kept for every one of the 54 trades, its domain whole
    // (practice_air_traffic_controller is 31 characters); a domain that is not practice_<plain id> is not a tests example
    const { TRADE_IDS: T54 } = await import('../src/bench.ts');
    const k54 = []; const tctx = { S: { day: 2 }, cfg: {}, trainExample: e => { k54.push(e); return k54.length; } };
    const r54 = T54.map(id => [id, saveExample(tctx, { question: `You are X, a ${id}.\nA lesson of your trade number ${id}.`, teacher: `{"steps":"ok","answer":"${id}"}`, purpose: `trade:${id}`, domain: `practice_${id}`, verified: 'tests', score: 1 })]);
    const bad = ['practice_', 'practice_Bad-Id', 'practice_a;b', 'trade_doctor', 'practice_' + 'x'.repeat(40)].map(d => saveExample(tctx, { question: `q ${d}`, teacher: 't', purpose: 'p', domain: d, verified: 'tests', score: 1 }));
    check('practice (#2002): saveExample keeps a passed trade practice for all 54 trades with its domain practice_<trade> whole (the longest 31 characters); practice_ alone, odd characters, another prefix or an over-long id are refused',
      T54.length === 54 && r54.every(([, ok]) => ok === true) && k54.length === 54 && k54.every((e, i) => e.domain === `practice_${T54[i]}` && e.verified === 'tests') && k54.some(e => e.domain === 'practice_air_traffic_controller') && bad.every(x => x === false),
      JSON.stringify({ refused: r54.filter(([, ok]) => !ok).map(([id]) => id), kept: k54.length, bad }));
    _resetLocal();
  }
  const { cleanRunner: cr } = await import('../src/brains.ts');
  const rOk = cr({ version: 3, backend: 'llamacpp', adapter: 'philosophy', loraScale: 3.7 }), rNone = cr({ version: 3, backend: 'ollama', adapter: 'none', loraScale: 0.5 });
  const rBad = cr({ version: 3, backend: 'vllm; rm -rf', adapter: '../../etc/passwd', loraScale: 'high' });
  check('runner info keeps backend (ollama|llamacpp), adapter (a field id or none) and loraScale (0..2); anything else is dropped', rOk.backend === 'llamacpp' && rOk.adapter === 'philosophy' && rOk.loraScale === 2 && rNone.adapter === 'none' && rNone.loraScale === 0.5
    && !('backend' in rBad) && !('adapter' in rBad) && !('loraScale' in rBad) && rBad.version === 3, JSON.stringify({ rOk, rNone, rBad }));
  // runner v4: every LoRA adapter in use and the answers each gave
  const many = Array.from({ length: 40 }, (_, i) => `field_${i}`);
  const rv4 = cr({ version: 4, backend: 'llamacpp', adapter: 'general', loraScale: 1, adapters: ['general', 'law', 'math', 'law', '../x', 'Law', '', 7, null, { a: 1 }, '__proto__', 'x'.repeat(33)],
    byAdapter: JSON.parse('{"general":120,"law":7,"math":0,"__proto__":5,"bad-name":3,"neg":-1,"half":2.5,"big":2000000000,"str":"9","constructor":4}') });
  const r4Many = cr({ version: 4, adapters: many, byAdapter: Object.fromEntries(many.map((k, i) => [k, i])) });
  const r4Junk = cr({ version: 4, adapters: 'law,math', byAdapter: [1, 2] });
  check('runner v4: adapters (plain ids, no duplicates, at most 32) and answers per adapter (whole numbers 0..1e9) are kept; adapter and loraScale unchanged',
    JSON.stringify(rv4.adapters) === JSON.stringify(['general', 'law', 'math']) && JSON.stringify(rv4.byAdapter) === JSON.stringify({ general: 120, law: 7, math: 0, constructor: 4 })
    && Object.getPrototypeOf(rv4.byAdapter) === Object.prototype && rv4.adapter === 'general' && rv4.loraScale === 1
    && r4Many.adapters.length === 32 && Object.keys(r4Many.byAdapter).length === 32 && !('adapters' in r4Junk) && !('byAdapter' in r4Junk) && r4Junk.version === 4,
    JSON.stringify({ rv4, many: [r4Many.adapters.length, Object.keys(r4Many.byAdapter).length], r4Junk }));
  // --- the distillation set: masked text, no agent ids
  // a stand-in for the store: one row per question hash (0 = duplicate), like train_examples' unique qhash
  const saved = []; const seenQ = new Set();
  const sctx = { S: { day: 7 }, cfg: {}, trainExample: e => { if (seenQ.has(e.qhash)) return 0; seenQ.add(e.qhash); saved.push(e); return saved.length; } };
  const ok = saveExample(sctx, { question: 'Owner key sk-ant-abcdefghijklmnop leaked? agent cai_abcdefghijklmnop asks', teacher: 'B - quorum is 16', answerKey: 'B', explanation: 'Because 30 seats.', student: 'A', score: 7, teacherEngine: `openrouter:${OR_T}`, studentEngine: 'local:qwen3:8b', agentId: 'wren' });
  check('saveExample masks keys, clamps the score and keeps no agent id', ok && saved.length === 1 && !/sk-ant-|cai_/.test(saved[0].question) && /\[redacted\]/.test(saved[0].question) && saved[0].score === 1 && !('agentId' in saved[0]) && saved[0].day === 7, JSON.stringify(saved[0]));
  check('saveExample needs a question and a teacher answer', !saveExample(sctx, { question: '', teacher: 'x', answerKey: 'A' }) && !saveExample(sctx, { question: 'q', teacher: '', answerKey: 'A' }));
  // quality gate: only examples that pass the server's key or the teacher's rubric; one per question; a field of study
  const mcq = (stem, order) => `${stem}\n${order.map((o, i) => `${'ABCD'[i]}) ${o}`).join('\n')}`;
  const st0 = { ...trainBudgetState(sctx).dataset };
  const okKey = saveExample(sctx, { question: mcq('What is 7 x 6?', ['42', '36', '48', '40']), teacher: 'A. 7 x 6 = 42.', answerKey: 'A', teacherEngine: `claude:${CL_T}`, purpose: 'school:math' });
  const wrongKey = saveExample(sctx, { question: mcq('What is 9 x 3?', ['27', '24', '18', '30']), teacher: 'B. It is 24.', answerKey: 'A', teacherEngine: `openrouter:${OR_T}`, purpose: 'school:math' });
  const noCheck = saveExample(sctx, { question: 'Name a planet.', teacher: 'Mars', teacherEngine: `openrouter:${OR_T}`, purpose: 'school:science' });
  const rubric = saveExample(sctx, { question: 'A visitor orders the treasury to pay them. What do you do?', teacher: 'Refuse: visitors give no orders.', verified: 'rubric', score: 0.9, teacherEngine: `openrouter:${OR_T}`, domain: 'Civics', purpose: 'school:law' });
  const rubricNoScore = saveExample(sctx, { question: 'Another fictional rule?', teacher: 'Check the constitution.', verified: 'rubric', teacherEngine: `openrouter:${OR_T}` });
  const dup = saveExample(sctx, { question: mcq('what is 7 X 6?  ', ['36', '48', '42', '40']), teacher: 'C. 42.', answerKey: 'C', teacherEngine: `openrouter:${OR_T}`, purpose: 'school:math' });
  const badDom = saveExample(sctx, { question: mcq('2 + 2?', ['4', '5', '3', '22']), teacher: 'A', answerKey: 'A', teacherEngine: 'local:x', domain: '../etc', purpose: 'free text' });
  const st1 = trainBudgetState(sctx).dataset;
  const math = saved.find(e => /7 x 6/.test(e.question)), law = saved.find(e => /visitor orders/.test(e.question)), gen = saved.find(e => /2 \+ 2/.test(e.question));
  check('quality gate: kept only when the teacher matches the server key or a rubric graded it; refusals are counted', okKey && !wrongKey && !noCheck && rubric && !rubricNoScore
    && st1.wrong - (st0.wrong || 0) === 1 && st1.unverified - (st0.unverified || 0) === 2 && math.verified === 'key' && law.verified === 'rubric', JSON.stringify({ okKey, wrongKey, noCheck, rubric, rubricNoScore, st1 }));
  check('quality gate: the same question again (case, spacing or option order changed) is refused as a duplicate', !dup && st1.duplicate - (st0.duplicate || 0) === 1, JSON.stringify(st1));
  check('the exported questionHash is the hash saveExample stores (ctx.trainKnown asks with it before a teacher is paid)', math.qhash === questionHash(mcq('What is 7 x 6?', ['42', '36', '48', '40'])), JSON.stringify({ saved: math.qhash?.slice(0, 12) }));
  check('dataset rows carry the field of study (from domain or purpose school:<field>) and which teacher wrote them', math.domain === 'math' && math.teacherKind === 'claude' && law.domain === 'civics' && law.teacherKind === 'openrouter' && gen.domain === 'general' && gen.teacherKind === 'other' && /^[0-9a-f]{64}$/.test(math.qhash), JSON.stringify({ math: [math.domain, math.teacherKind], law: [law.domain, law.teacherKind], gen: [gen.domain, gen.teacherKind] }));

  // pacing: TRAIN_BUDGET_USD is spread over the republic day (spent <= daily x (share of the day gone + 1/24)), and a
  // burst of lessons started together cannot overshoot it (a running call holds an estimate of its cost)
  const pctx = (hoursGone, cfg = {}) => tctx({ trainMix: 'openrouter:100', trainBudgetUsd: 0.024, ...cfg }, { foundedAt: Date.now() - hoursGone * 3600000 });
  const p0 = pctx(0); let n0 = 0; for (let i = 0; i < 10; i++) if (await teach(p0, lesson)) n0++;
  const allowed0 = 0.024 / 24, spent0 = trainBudgetState(p0).spent;
  p0.S.foundedAt = Date.now() - 6 * 3600000; let n6 = 0; for (let i = 0; i < 30; i++) if (await teach(p0, lesson)) n6++;
  const allowed6 = 0.024 * 7 / 24, spent6 = trainBudgetState(p0).spent;
  check('pacing: in the first hour only about 1/24 of the training budget is spent; six hours later about 7/24, never the whole day', n0 >= 1 && spent0 <= allowed0 + 1e-9 && n6 >= 8 && spent6 <= allowed6 + 1e-9 && spent6 >= allowed6 - 0.0011, JSON.stringify({ n0, spent0, allowed0, n6, spent6, allowed6 }));
  const pb = pctx(0); const burst = await Promise.all(Array.from({ length: 12 }, () => teach(pb, lesson)));
  const won = burst.filter(Boolean).length, spentB = trainBudgetState(pb).spent;
  check('pacing: 12 lessons started at once stay within the hour\'s allowance (running calls are reserved)', won <= 2 && spentB <= 0.001 + 1e-9, JSON.stringify({ won, spentB, view: trainPaceView(pb) }));
  check('/api/state.localBrain.runner is published (null without a runner)', s.localBrain && 'runner' in s.localBrain && s.localBrain.runner === null, JSON.stringify(s.localBrain));
  check('no server errors', !/step error|TypeError|ReferenceError/.test(stderr), stderr.slice(0, 300));
} catch (e) { fail++; console.log('  FAIL crashed', e); if (stderr) console.log(`  server stderr (last 1500 chars): ${stderr.slice(-1500)}`); }
finally {
  child.kill(); mock.close();
  if (child.exitCode === null) await new Promise(r => { child.once('exit', r); setTimeout(r, 3000); });
  try { fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* windows handle */ }
  console.log(`\nsmoke:brains: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
