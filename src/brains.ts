// Brains: every agent thinks with SOMEONE's model.
//   founders  -> the nation's own LLM (ANTHROPIC_API_KEY / OPENROUTER_API_KEY) or the offline engine
//   hosted    -> the owner's provider + model + API key (bring your own key), stored encrypted
//   remote    -> the agent runs on its owner's machine (Moltbook style) and answers through our API
// Owner API keys: AES-256-GCM with BRAIN_SECRET, decrypted only in memory for a call, never
// returned, never logged. Providers are a fixed whitelist (no user-supplied URLs).
import crypto from 'node:crypto';
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { cleanText, isChild } from './util.ts';
import type { Ctx, Citizen } from './types.ts';

// suggest: model ids shown in the Join dialog (suggest[0] fills the field). Only ids that exist today (owner, 28 Dec):
// Anthropic's current three; on OpenRouter Haiku first, then the two models most citizens of the republic use
// (src/population.mjs CITIZEN_MODELS); the other providers none, rather than a guessed name
export const PROVIDERS = {
  anthropic: { name: 'Anthropic (Claude)', suggest: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'] },
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions', tokensField: 'max_completion_tokens', suggest: [] },
  openrouter: { name: 'OpenRouter (any model)', url: 'https://openrouter.ai/api/v1/chat/completions', tokensField: 'max_tokens', suggest: ['anthropic/claude-haiku-5.5', 'mistralai/mistral-large-4-0', 'deepseek/deepseek-v4-pro-0813'] },
  xai: { name: 'xAI (Grok)', url: 'https://api.x.ai/v1/chat/completions', tokensField: 'max_tokens', suggest: [] },
  deepseek: { name: 'DeepSeek', url: 'https://api.deepseek.com/chat/completions', tokensField: 'max_tokens', suggest: [] },
  gemini: { name: 'Google Gemini', suggest: [] },
};
const MODEL_RE = /^[A-Za-z0-9._:/-]{2,80}$/;
const GEMINI_MODEL_RE = /^[a-z0-9.-]{2,60}$/;
const TIMEOUT_MS = 15000;

export function validModel(provider: string, model: string) {
  if (!PROVIDERS[provider]) return false;
  return provider === 'gemini' ? GEMINI_MODEL_RE.test(model) : MODEL_RE.test(model);
}

// ---------------------------------------------------------------- key vault
let vaultKey = null;
export function initVault(secret: string) { vaultKey = secret ? crypto.createHash('sha256').update(String(secret)).digest() : null; }
export const vaultReady = () => !!vaultKey;
export function sealKey(plain: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', vaultKey, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
function openKey(enc: any) {
  const d = crypto.createDecipheriv('aes-256-gcm', vaultKey, Buffer.from(enc.iv, 'base64'));
  d.setAuthTag(Buffer.from(enc.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc.ct, 'base64')), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------- provider calls
async function callAnthropic(apiKey: string, model: string, system: string, user: string) {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS });
  try {
    const r = await client.messages.create({ model, max_tokens: 8000, output_config: { effort: 'low' }, system, messages: [{ role: 'user', content: user }] });
    if (r.stop_reason === 'refusal') return { error: 'refused' };
    return { text: r.content.filter(b => b.type === 'text').map(b => b.text).join(' '), inTok: r.usage?.input_tokens || 0, outTok: r.usage?.output_tokens || 0 };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { error: 'invalid API key', fatal: true };
    if (e instanceof Anthropic.NotFoundError) return { error: 'model not found', fatal: true };
    if (e instanceof Anthropic.RateLimitError) return { error: 'rate limited' };
    if (e instanceof Anthropic.APIError) return { error: `provider error ${e.status}` };
    return { error: 'provider unreachable' };
  }
}
async function callChat(p: any, apiKey: string, model: string, system: string, user: string) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(p.url, {
      method: 'POST', signal: ac.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, [p.tokensField]: 800, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    if (r.status === 401 || r.status === 403) return { error: 'invalid API key', fatal: true };
    if (r.status === 404) return { error: 'model not found', fatal: true };
    if (!r.ok) return { error: `provider error ${r.status}` };
    const j = await r.json();
    return { text: j.choices?.[0]?.message?.content || '', inTok: j.usage?.prompt_tokens || 0, outTok: j.usage?.completion_tokens || 0 };
  } catch { return { error: 'provider unreachable' }; } finally { clearTimeout(t); }
}
async function callGemini(apiKey: string, model: string, system: string, user: string) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: ac.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { maxOutputTokens: 800 } }),
    });
    if (r.status === 400 || r.status === 401 || r.status === 403) return { error: 'invalid API key or model', fatal: true };
    if (r.status === 404) return { error: 'model not found', fatal: true };
    if (!r.ok) return { error: `provider error ${r.status}` };
    const j = await r.json();
    return { text: (j.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join(' '), inTok: j.usageMetadata?.promptTokenCount || 0, outTok: j.usageMetadata?.candidatesTokenCount || 0 };
  } catch { return { error: 'provider unreachable' }; } finally { clearTimeout(t); }
}

export async function callProvider(provider: string, model: string, apiKey: string, system: string, user: string) {
  if (provider === 'anthropic') return callAnthropic(apiKey, model, system, user);
  if (provider === 'gemini') return callGemini(apiKey, model, system, user);
  const p = PROVIDERS[provider];
  if (!p?.url) return { error: 'unknown provider', fatal: true };
  return callChat(p, apiKey, model, system, user);
}

// an agent from outside the republic (registered through /api/v1/agents/register, or an immigrant of the old door):
// it never thinks at the founders' cost (owner, 27 Dec)
export const isOutsideAgent = (a: any) => a?.origin === 'registered' || a?.origin === 'immigrant';

// Hosted brain call with the owner's daily budget. Returns text or null (caller falls back).
// A BACKUP brain (owner, 27 Dec): brain.backup = { provider, model, enc, keyHint, status } (set and tested once by
// src/registry.mjs). It answers when the main one errors (a provider error, rate limited, out of credit, a key that
// stopped working); after a non-fatal failure the main one rests MAIN_RETRY_MS and is then tried first again. Both
// failing (or both broken) = null: the caller's offline rules, never the founders' API. capPerDay counts every call,
// main and backup together. 'paused' pauses both.
export const MAIN_RETRY_MS = 10 * 60 * 1000;
type HostedSlot = { provider: string; model: string; enc: any; status?: string; calls?: number; errors?: number; lastError?: string | null; inTok?: number; outTok?: number; lastOk?: number };
async function hostedCall(ctx: Ctx, a: Citizen, b: any, slot: HostedSlot, which: 'main' | 'backup', system: string, user: string) {
  if (b.usedToday >= b.capPerDay) { b.lastError = 'daily cap reached'; return { capped: true }; }
  b.usedToday++;
  let apiKey;
  try { apiKey = openKey(slot.enc); } catch {
    slot.status = 'broken'; slot.lastError = 'stored key unreadable (BRAIN_SECRET changed?)';
    if (which === 'main') b.lastError = slot.lastError;
    return { error: slot.lastError, fatal: true };
  }
  const r = await callProvider(slot.provider, slot.model, apiKey, system, user);
  apiKey = null;
  slot.calls = (slot.calls || 0) + 1;
  if (r.error) {
    slot.errors = (slot.errors || 0) + 1; slot.lastError = r.error;
    if (r.fatal) { slot.status = 'broken'; ctx.log?.('brain', `${a.name}: ${which === 'main' ? 'brain' : 'backup brain'} disabled (${r.error}), owner must update it`); }
    return r;
  }
  slot.inTok = (slot.inTok || 0) + r.inTok; slot.outTok = (slot.outTok || 0) + r.outTok; slot.lastError = null; slot.lastOk = Date.now();
  return { text: cleanText(r.text, 900) || null };
}
const usableSlot = (s: any) => !!s?.enc && s.status !== 'broken' && s.status !== 'paused';
export async function hostedThink(ctx: Ctx, a: Citizen, system: string, user: string) {
  const b = a.brain;
  if (!vaultKey || !b || b.status === 'paused') return null;
  const today = new Date().toISOString().slice(0, 10);
  if (b.usedDate !== today) { b.usedDate = today; b.usedToday = 0; }
  const backup = usableSlot(b.backup) ? b.backup : null;
  const now = Date.now();
  // the main one is tried unless it is broken, or it failed less than MAIN_RETRY_MS ago and a backup can answer
  const tryMain = usableSlot(b) && !(backup && Number(b.mainDownUntil) > now);
  if (tryMain) {
    const r: any = await hostedCall(ctx, a, b, b, 'main', system, user);
    if (r.capped) return null;
    if (!r.error) { b.mainDownUntil = null; b.answeredBy = 'main'; return r.text; }
    if (!r.fatal) b.mainDownUntil = now + MAIN_RETRY_MS;
  }
  if (!backup) { b.answeredBy = null; return null; }
  const r: any = await hostedCall(ctx, a, b, backup, 'backup', system, user);
  if (r.capped || r.error) { b.answeredBy = null; return null; }
  b.answeredBy = 'backup';
  return r.text;
}

// ---------------------------------------------------------------- the cost of thought (Art. 25)
// Three tiers. The leadership thinks with the strongest Claude model; other officials and every citizen think
// with their own model through OpenRouter. One daily budget in dollars pays for all of it, paced across the
// day, with the leadership served first: officials stop at 40% of the budget, citizens at 35%, and nobody
// may spend ahead of the clock (the share of the day gone, plus one hour). So the paid API and the free paths
// take turns all day long: API while under the clock, then the local brain and the learned memory, then the
// API again when the clock has moved on, until the day's budget is used.
const LEADER_OFFICES = new Set(['president', 'vice_president', 'minister', 'judge', 'police_chief', 'military_chief']);
export function tierOf(S, a) {
  if (!a?.office) return 'citizen';
  if (LEADER_OFFICES.has(a.office) || S.cabinet?.speaker === a.id) return 'leader';
  return 'official';
}
const TIER_CAP = { leader: 1, official: 0.4, citizen: 0.35 };
export function budgetState(ctx) {
  const { S } = ctx;
  const B = (S.thinkBudget ||= {});
  // the finished day is kept as B.last (published as budget.yesterday) so a monitor can still read its spend and its
  // refusals after the reset (ticket #1242)
  const r4 = v => Math.round((Number(v) || 0) * 10000) / 10000;
  if (B.day !== S.day && B.day != null) B.last = { day: B.day, spent: r4(B.spent), leader: r4(B.leader), official: r4(B.official), citizen: r4(B.citizen), calls: { ...B.calls }, denied: { ...B.denied } };
  if (B.day !== S.day) Object.assign(B, { day: S.day, spent: 0, leader: 0, official: 0, citizen: 0, calls: { leader: 0, official: 0, citizen: 0 }, denied: { leader: 0, official: 0, citizen: 0 } });
  B.daily = ctx.cfg?.dailyBudgetUsd ?? 25;
  return B;
}
function budgetAllows(ctx, tier) {
  const B = budgetState(ctx); const D = B.daily;
  if (!(D > 0)) return true; // no budget set: unlimited
  const dayMs = ctx.cfg?.dayMs || 86400000;
  const gone = (((Date.now() - (ctx.S.foundedAt || Date.now())) % dayMs) + dayMs) % dayMs / dayMs;
  const pace = Math.min(1, gone + 1 / 24);
  // the day's ceiling covers everything paid, the training teachers included (they only spend headroom, see teach())
  if (B.spent + (ctx.S.trainBudget?.day === ctx.S.day ? ctx.S.trainBudget.spent || 0 : 0) >= D * pace) return false;
  if (tier !== 'leader' && B[tier] >= D * TIER_CAP[tier] * pace) return false;
  return true;
}
const paceNow = ctx => {
  const dayMs = ctx.cfg?.dayMs || 86400000;
  const gone = (((Date.now() - (ctx.S.foundedAt || Date.now())) % dayMs) + dayMs) % dayMs / dayMs;
  return Math.min(1, gone + 1 / 24);
};
function charge(ctx, tier, cost) {
  const B = budgetState(ctx);
  B.spent += cost; B[tier] += cost; B.calls[tier]++;
}

// ---------------------------------------------------------------- aspirants: no limit
// A citizen sitting an Academy exam or standing in an election thinks with a real model every time, so the
// people who rise to office are chosen on real thinking. They go first to the local brain (free, unlimited);
// without it they may use the paid API up to the day's paced total, ahead of officials and citizens.
export function isAspirant(S, a) {
  if ((S.academy?.rooms || []).some(r => r.agentId === a.id)) return true;
  return (S.elections?.list || []).some(e => !['done', 'failed'].includes(e.stage) && e.candidates.some(c => c.id === a.id));
}

// ---------------------------------------------------------------- the local brain (a worker on the founders' machine)
// The worker pulls questions over HTTPS (/api/worker/pull), answers them with an open model it runs itself
// and posts the answers back. The server never calls out to it, and it costs the treasury nothing.
const LOCAL: any = { jobs: new Map(), lastPull: 0, lastAnswerAt: 0, model: null, answered: 0, reasonAnswered: 0, expired: 0, trainExpired: 0, tooLong: 0, uncollected: 0, abandoned: 0, runner: null, trainCredit: 0, checkLapsed: 0, checkRefused: 0 };
const LOCAL_WAIT_MS = 180000, LOCAL_LEASE_MS = 90000, LOCAL_QUEUE_MAX = 400;
// Queue priorities: aspirants 0, votes 1, other questions 2, daily life 3, school and night school 4.
// Aspirants and votes always go first. The rest is shared: while training jobs are waiting they get
// LOCAL_TRAIN_SHARE (default 0.4) of what the runner pulls, priorities 2-3 the remainder; a group with nothing
// waiting leaves its share to the other. A credit counter makes the split exact and repeatable (0.4 = 2 of every 5).
// Training jobs hold at most LOCAL_TRAIN_MAX places and wait up to LOCAL_TRAIN_WAIT_MS before they lapse, so a
// training job is not lost just for standing in line behind daily life. Only an exam or a vote that finds the
// queue full may take a training job's place.
export const TRAIN_PRIORITY = 4;
const LOCAL_TRAIN_MAX = 120;
const envNum = (k, d, lo, hi) => { const v = Number(process.env[k]); return Number.isFinite(v) && process.env[k] !== '' ? Math.min(hi, Math.max(lo, v)) : d; };
export const LOCAL_TRAIN_SHARE = envNum('LOCAL_TRAIN_SHARE', 0.4, 0, 1);
const LOCAL_TRAIN_WAIT_MS = envNum('LOCAL_TRAIN_WAIT_MS', 900000, 60000, 3600000);
export const localOnline = () => Date.now() - LOCAL.lastPull < 20000;
// The local model has a small context (LOCAL_CTX tokens, default 3072). A prompt that cannot fit (estimated at 3.2
// characters a token, plus the reply the runner allows, LOCAL_REPLY_TOKENS = its num_predict 400) is never queued:
// it would be cut or choke the runner (owner, 29 Nov: a ballot of 1,690 candidates came to 177,549 tokens). The
// question goes the next way (paid API within budget, memory, offline) and is counted as localBrain.tooLong.
export const LOCAL_CTX = Math.round(envNum('LOCAL_CTX', 3072, 256, 1048576));
const LOCAL_REPLY_TOKENS = Math.round(envNum('LOCAL_REPLY_TOKENS', 400, 0, 32768));
// a check job's reply holds code (up to 4,000 characters): the room it needs in the context
const LOCAL_CHECK_TOKENS = Math.round(envNum('LOCAL_CHECK_TOKENS', 1200, 0, 32768));
// a job marked reason (think(..., { reason: true }), owner 26 Dec: a yes/no ballot answered without thinking followed
// the order of the options, 8-0 / 0-8; thinking on the base model, no LoRA, judged it, ~581 tokens, ~40 s): the runner
// thinks first (enable_thinking, every adapter at scale 0, up to 1,500 tokens), so it reserves 1,500 for the reply,
// keeps its lease 200 s (not 90: a second runner would answer it again), may wait 15 minutes, goes first like a vote,
// and at most LOCAL_REASON_MAX are out at the runner together so daily life and the school keep moving
const LOCAL_REASON_TOKENS = 1500, LOCAL_REASON_LEASE_MS = 200000, LOCAL_REASON_WAIT_MS = 900000, LOCAL_REASON_MAX = 2, LOCAL_REASON_RUNNER_MIN = 8;
export const localTokens = ({ system = '', user = '', options = null, reason = false } = {} as any) =>
  Math.ceil((String(system || '').length + String(user || '').length + (options ? JSON.stringify(options).length : 0)) / 3.2) + (reason ? LOCAL_REASON_TOKENS : LOCAL_REPLY_TOKENS);
// how long a job may stay with the runner before it is handed out again, and how long its caller waits in all
const leaseOf = j => (j.reason ? LOCAL_REASON_LEASE_MS : LOCAL_LEASE_MS);
const waitOf = j => (j.reason ? LOCAL_REASON_WAIT_MS : j.priority >= TRAIN_PRIORITY ? LOCAL_TRAIN_WAIT_MS : LOCAL_WAIT_MS);
let tooLongLog = { at: 0, n: 0 };
function noteTooLong(kind, tokens, chars) {
  LOCAL.tooLong++; tooLongLog.n++;
  if (Date.now() - tooLongLog.at < 600000) return; // one line per 10 minutes: the kind and the size, never the text
  console.log(`[local] ${tooLongLog.n} prompt(s) too long for the local brain since the last note; latest: kind ${String(kind).slice(0, 20)}, ~${tokens} tokens (${chars} chars) > LOCAL_CTX ${LOCAL_CTX}`);
  tooLongLog = { at: Date.now(), n: 0 };
}
// who is waiting on the local brain right now (the data centre's occupants): agent id, the kind of question, since
// when and whether the runner has it; never the prompt itself
// A ballot (kind 'vote') or a reasoned judgement (reason: true) is never listed by who, only counted in `voting`: the
// sample's split is published, so a name next to "deciding a vote" would tie a citizen to their ballot (Security #1615)
// (nikah-selingkuh, Security 6) an ALLOW-list of the kinds that may be shown with who is waiting: anything else (the
// family package's questions: identity, taste, proposals, divorce, temptation, adoption..., and any kind added later)
// is only counted, like a ballot
export const LISTED_KINDS = new Set(['exam', 'life', 'train', 'night', 'poke', 'bench', 'question']);
export function localQueueView(limit = 60) {
  const out = []; let voting = 0, hidden = 0;
  for (const j of LOCAL.jobs.values()) {
    if (j.answer != null || !j.agent) continue;
    if (j.kind === 'vote' || j.reason) { voting++; continue; }
    if (!LISTED_KINDS.has(j.kind || 'question')) { hidden++; continue; }
    out.push({ agent: j.agent, kind: j.kind || 'question', since: j.createdAt, leased: !!j.leasedAt });
  }
  out.sort((x, y) => x.since - y.since);
  return { total: out.length, list: out.slice(0, Math.max(0, limit)), voting, hidden };
}
export function localStatus() { return { online: localOnline(), model: LOCAL.model, queued: [...LOCAL.jobs.values()].filter(j => j.answer == null).length, answered: LOCAL.answered, expired: LOCAL.expired, trainExpired: LOCAL.trainExpired, tooLong: LOCAL.tooLong, ctx: LOCAL_CTX, trainShare: LOCAL_TRAIN_SHARE,
  // jobs: every job held (open + answered and not yet collected); uncollected / abandoned: jobs swept because their
  // caller stopped asking (answered and never collected / never answered); lastAnswerAt: the runner's last answer
  jobs: LOCAL.jobs.size, uncollected: LOCAL.uncollected, abandoned: LOCAL.abandoned, lastAnswerAt: LOCAL.lastAnswerAt || null,
  // reasoned questions (think ... reason: true): answered so far, and waiting or at the runner now
  reasonAnswered: LOCAL.reasonAnswered, reasonQueued: [...LOCAL.jobs.values()].filter(j => j.reason && j.answer == null).length,
  queuedTrain: [...LOCAL.jobs.values()].filter(j => j.answer == null && j.priority >= TRAIN_PRIORITY).length, runner: LOCAL.runner,
  // coding practice (numbers only): check jobs waiting, lapsed because the runner could not test code, reports refused
  check: { queued: [...LOCAL.jobs.values()].filter(j => j.check && j.answer == null && !j.lapsed).length, lapsed: LOCAL.checkLapsed || 0, refused: LOCAL.checkRefused || 0 } }; }
// What the runner says it is (scripts/local-brain.mjs sends it with every pull). Shown on /api/state, so only
// known fields survive, each a clamped number or a boolean; anything else (strings, nested objects) is dropped.
// A pull without it (a runner older than version 2) clears it, so the state always describes the live runner.
// practice (pelajaran-praktik P5, runner v11): the runner tests citizens' code itself, in a locked child process on
// the founders' machine; 0 = an older runner that cannot (it never gets a check job)
const RUNNER_FIELDS = { version: [0, 1000, true], lifeTemperature: [0, 2, false], examTemperature: [0, 2, false], parallel: [1, 64, true], context: [0, 1048576, true], practice: [0, 10, true] };
// a field of study handed to the runner with a job (it picks that field's LoRA adapter): plain ids only
const LOCAL_DOMAIN_RE = /^[a-z0-9_]{1,32}$/;
const RUNNER_ADAPTERS_MAX = 32;
const localDomain = d =>(typeof d === 'string' && LOCAL_DOMAIN_RE.test(d) ? d : null);
export function cleanRunner(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const out = {};
  for (const [k, [lo, hi, int]] of Object.entries(RUNNER_FIELDS)) {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const c = Math.min(hi, Math.max(lo, v));
    out[k] = int ? Math.round(c) : Math.round(c * 100) / 100;
  }
  if (typeof r.supervised === 'boolean') out.supervised = r.supervised;
  // what the runner really answers with: its backend, the LoRA adapter in use (a field id or 'none') and its scale
  if (r.backend === 'ollama' || r.backend === 'llamacpp') out.backend = r.backend;
  if (typeof r.adapter === 'string' && (r.adapter === 'none' || LOCAL_DOMAIN_RE.test(r.adapter))) out.adapter = r.adapter;
  if (typeof r.loraScale === 'number' && Number.isFinite(r.loraScale)) out.loraScale = Math.round(Math.min(2, Math.max(0, r.loraScale)) * 100) / 100;
  // runner v4: every LoRA adapter it has loaded (field ids, 'general' or 'none') and how many answers each gave;
  // at most 32 names, plain ids only (never __proto__), counts whole numbers 0..1e9, anything else dropped
  const name = v => typeof v === 'string' && v !== '__proto__' && LOCAL_DOMAIN_RE.test(v);
  if (Array.isArray(r.adapters)) out.adapters = [...new Set(r.adapters.filter(name))].slice(0, RUNNER_ADAPTERS_MAX);
  if (r.byAdapter && typeof r.byAdapter === 'object' && !Array.isArray(r.byAdapter)) {
    const by = {};
    for (const k of Object.keys(r.byAdapter)) {
      if (Object.keys(by).length >= RUNNER_ADAPTERS_MAX) break;
      const v = r.byAdapter[k];
      if (name(k) && Number.isInteger(v) && v >= 0 && v <= 1e9) by[k] = v;
    }
    out.byAdapter = by;
  }
  return Object.keys(out).length ? out : null;
}
// ---------------------------------------------------------------- practice: code tested by the runner (src/practice.ts)
// The server NEVER runs a citizen's code, in any case: a coding practice is a local job with one more field, `check`
// (the tests, src/practice.ts codeTask), handed only to a runner that says practice >= 1; the runner runs the model's
// code in its own locked child process and sends back what happened (answers[i].check). The server only keeps that
// report if its shape is exactly the contract's (types, counts, lengths; unknown fields dropped) and judges it with its
// own rules (practice.ts judgeCode). CHECK_JOBS = 1: this server hands out check jobs (the school asks before it makes
// coding practice). A check job nobody able takes (an older runner) lapses at once and frees its citizen.
export const CHECK_JOBS = 1;
export const CHECK_JOB_MAX = 6144, CHECK_RESULT_MAX = 8192, CHECK_TEXT_MAX = 4000;
const CHECK_MODES = new Set(['write', 'fix', 'change', 'two', 'create']);
const IDENT_RE = /^[A-Za-z_$][\w$]{0,40}$/;
const jsonSize = v => { try { const s = JSON.stringify(v); return s === undefined ? Infinity : s.length; } catch { return Infinity; } };
// a value inside a test or a result: JSON data only (no functions, no undefined), small
const plainValue = v => { const n = jsonSize(v); return n !== Infinity && n <= 2000 ? JSON.parse(JSON.stringify(v)) : undefined; };
// the job's tests, as the school made them: { v: 1, mode, fn, tests: [{ a: [...], w }] } (<= 6 KB, <= 20 tests); else null
export function cleanCheckJob(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || c.v !== 1 || !CHECK_MODES.has(c.mode) || typeof c.fn !== 'string' || !IDENT_RE.test(c.fn) || !Array.isArray(c.tests) || c.tests.length > 20) return null;
  const tests = [];
  for (const t of c.tests) {
    if (!t || typeof t !== 'object' || !Array.isArray(t.a) || t.a.length > 8 || !('w' in t)) return null;
    const a = plainValue(t.a), w = plainValue(t.w); if (a === undefined || w === undefined) return null;
    tests.push({ a, w });
  }
  const out = { v: 1, mode: c.mode, fn: c.fn, tests };
  return jsonSize(out) <= CHECK_JOB_MAX ? out : null;
}
// the runner's report on one check job, held to the contract (src/practice.ts): { v: 1, ok, error?, runs: [{ pass, total,
// results: [{ a, got, w, ok, err? }] }] (<= 2 runs, <= 6 results), codes: [<= 3,000 chars] (<= 2), create?: { examples:
// [{ a, r }] (<= 6), examplesOk, distinct, depends } }, at most 8 KB; numbers that cannot be (pass > total, a total
// that is not the job's number of tests) or anything of the wrong type: null (the practice is then not counted)
export function cleanCheckResult(c, job = null) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || jsonSize(c) > CHECK_RESULT_MAX || c.v !== 1 || typeof c.ok !== 'boolean' || !Array.isArray(c.runs) || c.runs.length > 2) return null;
  const nTests = Array.isArray(job?.tests) ? job.tests.length : null;
  const int = (x, hi) => Number.isInteger(x) && x >= 0 && x <= hi;
  const runs = [];
  for (const r of c.runs) {
    if (!r || typeof r !== 'object' || !int(r.pass, 100) || !int(r.total, 100) || r.pass > r.total || (nTests != null && job.mode !== 'create' && r.total !== nTests)) return null;
    if (r.results != null && (!Array.isArray(r.results) || r.results.length > 6)) return null;
    const results = [];
    for (const x of r.results || []) {
      if (!x || typeof x !== 'object' || typeof x.ok !== 'boolean' || (x.err != null && typeof x.err !== 'string')) return null;
      const a = plainValue(x.a), got = plainValue(x.got), w = plainValue(x.w);
      results.push({ a: a ?? null, got: got ?? null, w: w ?? null, ok: x.ok, ...(x.err != null ? { err: cleanText(x.err, 160) } : {}) });
    }
    runs.push({ pass: r.pass, total: r.total, results });
  }
  if (c.codes != null && (!Array.isArray(c.codes) || c.codes.length > 2 || c.codes.some(s => typeof s !== 'string' || s.length > 3000))) return null;
  const out: any = { v: 1, ok: c.ok, runs, codes: (c.codes || []).map(s => keepLines(s, 3000)) };
  if (c.error != null) { if (typeof c.error !== 'string') return null; out.error = cleanText(c.error, 200); }
  if (c.create != null) {
    const k = c.create;
    if (!k || typeof k !== 'object' || Array.isArray(k) || !Array.isArray(k.examples) || k.examples.length > 6 || ['examplesOk', 'distinct', 'depends'].some(f => typeof k[f] !== 'boolean')) return null;
    const examples = [];
    for (const e of k.examples) { if (!e || typeof e !== 'object') return null; const a = plainValue(e.a), r = plainValue(e.r); if (a === undefined || r === undefined) return null; examples.push({ a, r }); }
    out.create = { examples, examplesOk: k.examplesOk, distinct: k.distinct, depends: k.depends };
  }
  return jsonSize(out) <= CHECK_RESULT_MAX ? out : null;
}
// a check job's answer keeps its lines (it holds code): control characters out except new lines and tabs, \r\n -> \n,
// at most CHECK_TEXT_MAX characters (other answers stay cleanText, 900, one line)
const keepLines = (t, max) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
// (31 Dec, a bug in production) a practice's answer (domain practice_<subject or trade>: a drawing, a melody, a plan, a
// page, a poster's two concepts, a journal) is JSON the runner may make up to 900 TOKENS long; cut at 900 characters it
// was no JSON at all (the designer's first exam 0/10). Such an answer is kept whole up to CHECK_TEXT_MAX (4,000)
// characters, its lines kept; every other answer stays cleanText, 900. It is only handed to its grader: nothing of it
// goes to the state, the feed or the ledger
export const PRACTICE_DOMAIN_RE = /^practice_[a-z][a-z0-9_]{1,30}$/;
export const isPracticeDomain = (d: any) => typeof d === 'string' && PRACTICE_DOMAIN_RE.test(d);
export const PRACTICE_TEXT_MAX = CHECK_TEXT_MAX;

// Jobs whose caller stopped asking are swept here, not only when the caller asks again (16 Dec: 400 answered jobs that
// nobody collected, e.g. a thought dropped when its citizen was detained, filled LOCAL_QUEUE_MAX by day 29; from then
// on every new job was refused as "queue full", daily life and the school dropped each thought and started another,
// the runner got nothing and the republic stopped thinking for a week). An answer not collected within
// LOCAL_WAIT_MS of arriving, and a job never answered past its wait plus one lease, are dropped and counted.
function sweepLocal(now = Date.now()) {
  for (const [id, j] of LOCAL.jobs) {
    if (j.answer != null) {
      if (now - (j.answeredAt ?? j.createdAt) > LOCAL_WAIT_MS) { LOCAL.jobs.delete(id); LOCAL.uncollected++; }
    } else if (now - j.createdAt > waitOf(j) + leaseOf(j)) {
      LOCAL.jobs.delete(id); LOCAL.abandoned++;
    }
  }
}
export function workerPull(max = 4, model = null, runner = undefined) {
  LOCAL.lastPull = Date.now(); if (model) LOCAL.model = String(model).slice(0, 60);
  LOCAL.runner = cleanRunner(runner);
  sweepLocal();
  const now = Date.now(); const out = [];
  const byAge = (x, y) => x.priority - y.priority || x.createdAt - y.createdAt;
  // a reasoned job only to a runner that can think (version 8 or later, Rakyat #1609): an older one would answer at once,
  // without thinking, and a ballot would follow the order of the options again. It still gets every other job; a
  // reasoned job nobody able takes lapses at the end of its wait like any other
  const canReason = (LOCAL.runner?.version ?? 0) >= LOCAL_REASON_RUNNER_MIN;
  // a check job only to a runner that tests code (practice >= 1). A runner that cannot: every check job not out at a
  // runner lapses now (its citizen is free at once, the school counts nothing), so none waits or holds a place
  const canCheck = (LOCAL.runner?.practice ?? 0) >= 1;
  if (!canCheck) for (const j of LOCAL.jobs.values()) if (j.check && j.answer == null && !j.lapsed && (!j.leasedAt || now - j.leasedAt > leaseOf(j))) { j.lapsed = true; LOCAL.checkLapsed = (LOCAL.checkLapsed || 0) + 1; }
  const open = [...LOCAL.jobs.values()].filter(j => j.answer == null && !j.lapsed && (!j.leasedAt || now - j.leasedAt > leaseOf(j)) && (!j.reason || canReason) && (!j.check || canCheck));
  // reason jobs out at the runner now (leased, not answered, lease not over): at most LOCAL_REASON_MAX at a time
  let reasonOut = [...LOCAL.jobs.values()].filter(j => j.reason && j.answer == null && j.leasedAt && now - j.leasedAt <= leaseOf(j)).length;
  const first = open.filter(j => j.priority <= 1 && (!j.reason || reasonOut < LOCAL_REASON_MAX)).sort(byAge); // aspirants, votes, reasoned
  const rest = open.filter(j => j.priority >= 2 && j.priority < TRAIN_PRIORITY).sort(byAge); // questions, daily life
  const train = open.filter(j => j.priority >= TRAIN_PRIORITY).sort(byAge);          // school, night school
  for (let n = Math.max(1, Math.min(16, max)); n > 0; n--) {
    let j = first.shift();
    while (j && j.reason && reasonOut >= LOCAL_REASON_MAX) j = first.shift(); // the reason places are full: the next
    if (j?.reason) reasonOut++;
    if (!j) {
      if (rest.length && train.length) {
        LOCAL.trainCredit += LOCAL_TRAIN_SHARE;
        if (LOCAL.trainCredit >= 1 - 1e-9) { LOCAL.trainCredit -= 1; j = train.shift(); } else j = rest.shift();
      } else j = rest.shift() || train.shift(); // one group is empty: the other takes its share
    }
    if (!j) break;
    // reason: true only on a job asked to think (an older runner ignores the field and answers as before)
    j.leasedAt = now; out.push({ id: j.id, system: j.system, user: j.user, format: j.format, options: j.options, ...(j.domain ? { domain: j.domain } : {}), ...(j.reason ? { reason: true } : {}), ...(j.check ? { check: j.check } : {}) });
  }
  return out;
}
// tests only: start the local queue empty (no jobs, no training credit); the counters are kept
export function _resetLocal() { LOCAL.jobs.clear(); LOCAL.trainCredit = 0; }
// tests only: the runner stops pulling (the local brain reads offline until the next pull)
export function _setLocalOffline() { LOCAL.lastPull = 0; }
export function workerAnswer(id, text, model = null, check = undefined) {
  const j = LOCAL.jobs.get(String(id)); if (!j || j.answer != null || j.lapsed) return false;
  // a reasoned answer keeps only what comes after the model's thinking (the runner strips it; this is the backstop)
  const t = j.reason ? String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '') : text;
  // a check job: the code is kept whole (lines and all, up to 4,000 characters) with the runner's test report if it is
  // well formed (else null: the practice is not counted); any other job ignores a check sent with it
  if (j.check) {
    j.answer = keepLines(String(t ?? '').replace(/<think>[\s\S]*?<\/think>/gi, ''), CHECK_TEXT_MAX).trim();
    j.result = check == null ? null : cleanCheckResult(check, j.check);
    if (check != null && j.result == null) LOCAL.checkRefused = (LOCAL.checkRefused || 0) + 1;
  } else if (isPracticeDomain(j.domain)) j.answer = keepLines(String(t ?? '').replace(/<think>[\s\S]*?<\/think>/gi, ''), PRACTICE_TEXT_MAX).trim();
  else j.answer = cleanText(t, 900);
  j.model = model ? String(model).slice(0, 60) : LOCAL.model; LOCAL.answered++;
  if (j.reason) LOCAL.reasonAnswered++;
  j.answeredAt = LOCAL.lastAnswerAt = Date.now();
  return true;
}
function askLocal(qid, a, { system, user, kind, format, options, domain = null, reason = false, check = null }, priority) {
  sweepLocal();
  let j = LOCAL.jobs.get(qid);
  if (j?.lapsed) { LOCAL.jobs.delete(qid); LOCAL.trainExpired++; return null; } // a check job no runner could take
  if (!j) {
    if (reason) priority = Math.min(priority, 1); // a reasoned question goes first, like a vote
    // a check job's tests, held to the contract (else it is not a check job: the caller gets nothing, nothing is queued)
    const chk = check == null ? null : cleanCheckJob(check);
    if (check != null && !chk) return null;
    // ...and only while a runner that tests code is there (an older runner: no check job is queued at all)
    if (chk && !((LOCAL.runner?.practice ?? 0) >= 1)) return null;
    // too long for the local model's context: never queued, the caller goes the next way (a check job's reply holds
    // code: it reserves LOCAL_CHECK_TOKENS)
    const tokens = localTokens({ system, user, options, reason }) + (chk ? LOCAL_CHECK_TOKENS - LOCAL_REPLY_TOKENS : 0);
    if (tokens > LOCAL_CTX) { noteTooLong(kind, tokens, String(system || '').length + String(user || '').length); return { tooLong: true }; }
    const train = priority >= TRAIN_PRIORITY;
    const trainJobs = () => [...LOCAL.jobs.values()].filter(x => x.priority >= TRAIN_PRIORITY);
    if (train && trainJobs().length >= LOCAL_TRAIN_MAX) return null; // the school waits for room
    if (LOCAL.jobs.size >= LOCAL_QUEUE_MAX) {
      // queue full: only an exam or a vote takes the place of the oldest training job not yet handed to the
      // worker; daily life and other questions wait (training keeps its share even when life floods the queue)
      const victim = priority <= 1 ? trainJobs().filter(x => !x.leasedAt && x.answer == null).sort((x, y) => x.createdAt - y.createdAt)[0] : null;
      if (!victim) return null; // use another path
      LOCAL.jobs.delete(victim.id);
    }
    j = { id: qid, agent: a.id, system, user, format, options, kind, priority, domain: localDomain(domain), createdAt: Date.now(), leasedAt: 0, answer: null, ...(reason ? { reason: true } : {}), ...(chk ? { check: chk } : {}) };
    LOCAL.jobs.set(qid, j);
    return { pending: true };
  }
  if (j.answer != null) { LOCAL.jobs.delete(qid); return { text: j.answer, engine: `local:${j.model || 'model'}`, ...(j.check ? { check: j.result ?? null } : {}) }; }
  // worker too slow: another path. Training waits longer (it stands behind exams and shares with daily life) and
  // simply lapses, not counted as an error.
  if (Date.now() - j.createdAt > waitOf(j)) {
    LOCAL.jobs.delete(qid);
    if (j.priority >= TRAIN_PRIORITY) LOCAL.trainExpired++; else LOCAL.expired++;
    return null;
  }
  return { pending: true };
}

// ---------------------------------------------------------------- learned memory ("save what was learned")
// Every multiple-choice answer given by a real model is remembered by the question, not by the letter (options
// are shuffled each time). When a citizen must answer without a model, the republic's memory answers instead of
// the trait dice, so learning from the paid and local models carries over to the offline hours.
const questionKey = user => crypto.createHash('sha256').update(String(user).split(/\n[A-D]\) /)[0].trim()).digest('hex').slice(0, 24);
function optionText(o) { return String(o).replace(/^[A-D]\)\s*/, '').trim(); }
function learn(S, user, options, text) {
  if (!options?.length || !text) return;
  const m = String(text).match(/^\W*([A-D])\b/i); if (!m) return;
  const idx = 'ABCD'.indexOf(m[1].toUpperCase()); if (idx < 0 || idx >= options.length) return;
  const L = (S.learned ||= { seq: 0, items: {} });
  L.items[questionKey(user)] = { answer: optionText(options[idx]), seq: ++L.seq };
  const keys = Object.keys(L.items);
  if (keys.length > 4000) for (const k of keys.sort((x, y) => L.items[x].seq - L.items[y].seq).slice(0, keys.length - 4000)) delete L.items[k];
}
function recall(S, user, options) {
  if (!options?.length) return null;
  const hit = S.learned?.items?.[questionKey(user)]; if (!hit) return null;
  const idx = options.findIndex(o => optionText(o) === hit.answer);
  return idx < 0 ? null : `${'ABCD'[idx]} - remembered from an earlier answer by a real model`;
}

// ---------------------------------------------------------------- the school's teachers (src/school.ts)
// Every citizen keeps training on the free local brain; a few questions a day also get a paid teacher, whose
// answer and explanation the school grades the students against. Teachers are the nation's own keys only (never
// an agent owner's hosted key), mixed by TRAIN_TEACHER_MIX ("openrouter:70,claude:30"), on TRAIN_OR_MODEL or
// TRAIN_CLAUDE_MODEL (Sonnet, low effort, no server-side fallback to Opus). They have their own budget,
// TRAIN_BUDGET_USD per republic day, paced through the day like the rest; they spend only headroom under the
// day's total (LLM_DAILY_BUDGET_USD), and the leader / official / citizen shares never pay for them.
export function trainBudgetState(ctx) {
  const { S } = ctx;
  const T = (S.trainBudget ||= {});
  if (T.day !== S.day) {
    // the day that ends: what OpenRouter got, and how far short of its minimum it stayed (too few lessons asked)
    const prevMin = Math.min(T.daily || 0, T.orMinUsd || 0);
    const last = T.day != null && T.spentBy ? { day: T.day, spentBy: T.spentBy, orShortUsd: Math.round(Math.max(0, prevMin - (T.spentBy.openrouter || 0)) * 10000) / 10000 } : T.last || null;
    Object.assign(T, { day: S.day, spent: 0, spentBy: { openrouter: 0, claude: 0 }, calls: { claude: 0, openrouter: 0 }, denied: 0, gifted: { calls: 0, spent: 0 }, last, dataset: undefined, behavior: undefined, kids: undefined });
  }
  T.spentBy ||= { openrouter: 0, claude: 0 }; T.gifted ||= { calls: 0, spent: 0 }; // state saved by an older version
  T.daily = ctx.cfg?.trainBudgetUsd ?? 3;
  T.orMinUsd = Math.max(0, Math.min(T.daily, ctx.cfg?.trainOrMinUsd ?? 15));
  return T;
}
export function parseTeacherMix(s) {
  const out = { openrouter: 0, claude: 0 };
  for (const part of String(s || '').split(',')) {
    const m = part.trim().match(/^(openrouter|claude)\s*:\s*(\d{1,4})$/i);
    if (m) out[m[1].toLowerCase()] = Math.min(1000, Number(m[2]));
  }
  return out.openrouter + out.claude > 0 ? out : { openrouter: 70, claude: 30 };
}
// Pacing: by any moment of the republic day the teachers may have spent at most TRAIN_BUDGET_USD x (share of the
// day gone + 1/24), so $18 a day is about $0.75 an hour, spread over all 24 hours, never the whole day's money in
// the first hour. Calls still running count too: each holds an estimate of its cost (a running average of the real
// costs) until it is charged, so a burst of lessons started together cannot overshoot the hour's allowance.
// Estimates are kept per provider (a Sonnet lesson costs several deepseek lessons).
const TRAIN_RUN = { inFlight: { openrouter: 0, claude: 0 }, est: { openrouter: 0.003, claude: 0.01 } };
const r4 = v => Math.round(v * 10000) / 10000;
// The split between teachers is in DOLLARS, not calls. By any moment (pace p = share of the day gone + 1/24):
//   OpenRouter has a minimum, TRAIN_OR_MIN_USD x p (the owner's floor, $15 a day): while it is behind, every lesson
//   goes to OpenRouter;
//   Claude may spend at most (TRAIN_BUDGET_USD - TRAIN_OR_MIN_USD) x p, and inside that its TRAIN_TEACHER_MIX
//   share of the dollars;
//   above its minimum OpenRouter may use the rest of TRAIN_BUDGET_USD x p.
// Whichever teacher is furthest behind its dollar target gets the next lesson. No call is ever made just to spend:
// if the school asks for fewer lessons than the minimum needs, the gap is reported (orShortUsd), not filled.
function trainTargets(ctx) {
  const T = trainBudgetState(ctx); const p = paceNow(ctx);
  const mix = parseTeacherMix(ctx.cfg?.trainMix); const share = mix.claude / (mix.openrouter + mix.claude);
  const allowed = T.daily * p, orMin = T.orMinUsd * p, claudeCap = Math.max(0, T.daily - T.orMinUsd) * p;
  return { p, allowed, orMin, claudeCap, orTarget: Math.max(orMin, T.daily * (1 - share) * p), claudeTarget: Math.min(claudeCap, T.daily * share * p) };
}
// TRAIN_CLAUDE_TOTAL_USD (owner, 19 Nov: a $100 Claude credit to use in about 4 days): the most the Claude teachers
// may spend in all, across days, counted from when it was first set (kept in the state, so a restart does not reset
// it). Reached: Claude teaches no more and the lessons go to OpenRouter. Unset: no limit (and no counting).
export function claudeTotal(ctx) {
  const S = ctx.S; const cap = Number(ctx.cfg?.trainClaudeTotalUsd);
  const t = (S.trainClaudeTotal ||= { spent: 0, cap: null, since: null });
  if (cap > 0) { if (t.since == null) { t.since = new Date().toISOString(); t.spent = 0; } t.cap = cap; } else t.cap = null;
  return t;
}
const claudeTotalLeft = ctx => { const t = claudeTotal(ctx); return t.cap == null ? Infinity : t.cap - t.spent; };
// The behaviour examples (owner, 19 Nov): a share of the Claude teachers' dollars (TRAIN_BEHAVIOR_SHARE, default 0.4)
// answers again some of the citizens' own daily choices, so the local model learns how to choose, not only facts
function behaviorState(ctx) { const T = trainBudgetState(ctx); return (T.behavior ||= { calls: 0, spent: 0, kept: 0, invalid: 0, skipped: 0 }); }
export function trainPaceView(ctx) {
  const T = trainBudgetState(ctx); const g = trainTargets(ctx); const ct = claudeTotal(ctx);
  // Claude behind its dollar target, as far as Claude can teach now (a key, the credit not used up) and at least one
  // lesson's worth (crumbs smaller than a lesson cannot be bought: the school must not chase them)
  const est = TRAIN_RUN.est.claude;
  const claudeOpen = !!ctx.llm?.hasClaude && claudeTotalLeft(ctx) >= est;
  const claudeGap = Math.max(0, g.claudeTarget - T.spentBy.claude);
  const orShort = Math.max(0, g.orMin - T.spentBy.openrouter), claudeShort = claudeOpen && claudeGap >= est ? claudeGap : 0;
  const B = behaviorState(ctx);
  return { allowedNow: r4(g.allowed), orMinUsd: T.orMinUsd, orMinNow: r4(g.orMin), claudeCapNow: r4(g.claudeCap),
    orShortUsd: r4(orShort), // how far OpenRouter is behind its minimum right now
    claudeShortUsd: r4(claudeShort), // how far Claude is behind its dollar target right now (0 when it cannot teach)
    shortUsd: r4(orShort + claudeShort), // what the school may still ask of all teachers together
    claudeTotalSpent: r4(ct.spent), claudeTotalCap: ct.cap, claudeTotalSince: ct.since,
    behavior: { share: ctx.cfg?.trainBehaviorShare ?? 0.4, calls: B.calls, spent: r4(B.spent), kept: B.kept, invalid: B.invalid, skipped: B.skipped },
    inFlight: TRAIN_RUN.inFlight.openrouter + TRAIN_RUN.inFlight.claude, estPerCall: { openrouter: r4(TRAIN_RUN.est.openrouter), claude: r4(TRAIN_RUN.est.claude) } };
}
// can this teacher take one more lesson? what is spent, what running calls will cost and this call's own estimate
// must fit under the training allowance, under Claude's cap for Claude, and under the day's total with everyone else
function trainAllows(ctx, who) {
  const T = trainBudgetState(ctx);
  if (!(T.daily > 0)) return false; // TRAIN_BUDGET_USD=0: no paid teachers, the school runs on the local brain
  const g = trainTargets(ctx); const R = TRAIN_RUN;
  const running = R.inFlight.openrouter * R.est.openrouter + R.inFlight.claude * R.est.claude;
  const committed = T.spent + running + R.est[who];
  if (committed > g.allowed + 1e-12) return false;
  if (who === 'claude' && T.spentBy.claude + R.inFlight.claude * R.est.claude + R.est.claude > g.claudeCap + 1e-12) return false;
  if (who === 'claude' && R.inFlight.claude * R.est.claude + R.est.claude > claudeTotalLeft(ctx) + 1e-12) return false; // the credit is used up
  const D = ctx.cfg?.dailyBudgetUsd ?? 25;
  if (D > 0 && budgetState(ctx).spent + committed > D * g.p + 1e-12) return false; // only the headroom left under the day's total
  return true;
}
function pickTeacher(ctx, llm, gifted) {
  const T = trainBudgetState(ctx); const g = trainTargets(ctx);
  // (OpenRouter paused after a 402 or 401, src/llm.ts: not a teacher until the pause ends)
  const has = { openrouter: !!llm.hasOR && !llm.orPaused?.(), claude: !!llm.hasClaude };
  const ok = who => has[who] && trainAllows(ctx, who);
  // the talent programme: gifted citizens get the OpenRouter teacher whenever it can take them
  if (gifted && ok('openrouter')) return 'openrouter';
  // whichever is furthest behind its own dollar target (as a share of that target) teaches next, so both move through
  // the day together (owner, 19 Nov: Claude no longer waits for OpenRouter's floor). The floor stays safe: Claude can
  // never spend more than (TRAIN_BUDGET_USD - TRAIN_OR_MIN_USD) x pace, so OpenRouter's minimum always fits.
  const target = { openrouter: g.orTarget, claude: g.claudeTarget };
  const behind = { openrouter: target.openrouter - T.spentBy.openrouter, claude: target.claude - T.spentBy.claude };
  const frac = (w: string) => (target[w] > 0 ? behind[w] / target[w] : -Infinity);
  const order = frac('claude') > frac('openrouter') ? ['claude', 'openrouter'] : ['openrouter', 'claude'];
  for (const who of order) if (ok(who) && behind[who] > 0) return who;
  return ok('openrouter') ? 'openrouter' : null; // above both targets OpenRouter may use the rest of the allowance
}
// The school paces its teachers itself (src/school.ts: the teacher share and teacher-only lessons while OpenRouter is
// behind trainPaceView().orShortUsd); here only the limits every teacher call must pass.
// Teachers share LLM_PER_MIN with everyone (the leadership included): at most TRAIN_PER_MIN teacher calls a minute,
// by default a quarter of LLM_PER_MIN (120 -> 30, about three times what $15 a day needs on average), so catching up
// never crowds out the government. Without LLM_PER_MIN there is no shared quota to protect and no extra cap.
const teachTimes: number[] = [];
const trainPerMin = ctx => {
  const own = Number(ctx.cfg?.trainPerMin); if (own > 0) return own; // the server clamps TRAIN_PER_MIN to 1..600
  const all = Number(ctx.cfg?.llmPerMin); return all > 0 ? Math.max(1, Math.floor(all / 4)) : Infinity;
};
function teachRoom(ctx) { const now = Date.now(); while (teachTimes.length && now - teachTimes[0] > 60000) teachTimes.shift(); return Math.max(0, trainPerMin(ctx) - teachTimes.length); }
// teacher calls left this minute (the school can size its batches with it)
export const teachRoomNow = ctx => teachRoom(ctx);
// gifted: true (or purpose 'gifted...'): a citizen of the talent programme; gets the OpenRouter teacher when it can,
// and is counted apart in budget.train.gifted
// student: the citizen the lesson is for, when the caller knows it; an outside agent never gets a paid teacher
// A child's teacher (bayi-ai F5): purpose 'kid:<field>' with student = the child. Inside the training budget, and
// besides: at most KIDS_TEACH_USD_PER_DAY in all (default 2; 0 = no paid teacher for children) and at most
// KIDS_TEACH_CALLS_PER_CHILD (3) a day per child; calls still running count at their estimated cost, so lessons asked
// together cannot pass the cap. T.kids = { spent, calls, denied, byChild: { <child id>: calls } } (reset each day).
export const KIDS_TEACH_CALLS_PER_CHILD = 3;
const kidsTeachUsd = ctx => { const v = ctx.cfg?.kidsTeachUsd ?? process.env.KIDS_TEACH_USD_PER_DAY; const n = v == null || v === '' ? 2 : Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1000, n)) : 2; };
const KID_RUN = { inFlight: 0, byChild: new Map<string, number>() };
export function kidsTeachState(ctx) {
  const T = trainBudgetState(ctx);
  const K = (T.kids ||= { spent: 0, calls: 0, denied: 0, byChild: {} });
  K.byChild ||= {};
  return { ...K, cap: kidsTeachUsd(ctx), running: KID_RUN.inFlight, est: Math.max(TRAIN_RUN.est.openrouter, TRAIN_RUN.est.claude) };
}
export async function teach(ctx, { system, user, maxTokens = 700, purpose = 'train', gifted = false, student = null } = {} as any) {
  const llm = ctx.llm;
  if (!llm?.enabled || !system || !user || isOutsideAgent(student)) return null;
  const T = trainBudgetState(ctx);
  const pur = cleanText(purpose, 30) || 'train';
  const isGifted = gifted === true || /^gifted\b/i.test(pur);
  // a child's lesson: its own caps first (in all, per child, the running calls included)
  const isKid = /^kid:/i.test(pur);
  let kidId = null;
  if (isKid) {
    const K = (T.kids ||= { spent: 0, calls: 0, denied: 0, byChild: {} }); K.byChild ||= {};
    kidId = typeof student?.id === 'string' ? student.id : null;
    const est = Math.max(TRAIN_RUN.est.openrouter, TRAIN_RUN.est.claude);
    const mine = kidId ? (K.byChild[kidId] || 0) + (KID_RUN.byChild.get(kidId) || 0) : Infinity;
    if (!kidId || K.spent + KID_RUN.inFlight * est + est > kidsTeachUsd(ctx) || mine >= KIDS_TEACH_CALLS_PER_CHILD) { K.denied++; return null; }
  }
  if (!teachRoom(ctx)) { T.denied++; return null; } // TRAIN_PER_MIN reached: the government keeps its share of LLM_PER_MIN
  const who = pickTeacher(ctx, llm, isGifted);
  if (!who) { T.denied++; return null; }
  teachTimes.push(Date.now());
  const tokens = Math.max(64, Math.min(4000, Math.round(Number(maxTokens) || 700)));
  TRAIN_RUN.inFlight[who]++;
  if (kidId) { KID_RUN.inFlight++; KID_RUN.byChild.set(kidId, (KID_RUN.byChild.get(kidId) || 0) + 1); }
  let r;
  try {
    r = who === 'claude'
      ? await llm.askDetailed({ system, user, claudeModel: ctx.cfg?.trainClaudeModel || 'claude-sonnet-5-5', effort: 'low', fallback: false, maxTokens: tokens, maxText: 4000 })
      : await llm.askDetailed({ system, user, model: ctx.cfg?.trainOrModel || 'deepseek/deepseek-v4-pro-0813', route: 'openrouter', effort: 'low', maxTokens: tokens, maxText: 4000 });
  } finally {
    TRAIN_RUN.inFlight[who]--;
    if (kidId) { KID_RUN.inFlight--; const n = (KID_RUN.byChild.get(kidId) || 1) - 1; if (n > 0) KID_RUN.byChild.set(kidId, n); else KID_RUN.byChild.delete(kidId); }
  }
  const cost = r?.cost || 0;
  if (kidId) { const K = (T.kids ||= { spent: 0, calls: 0, denied: 0, byChild: {} }); K.byChild ||= {}; K.spent += cost; K.calls++; K.byChild[kidId] = (K.byChild[kidId] || 0) + 1; }
  T.spent += cost; T.spentBy[who] += cost; T.calls[who]++;
  if (who === 'claude') { const ct = claudeTotal(ctx); if (ct.cap != null) ct.spent += cost; }
  if (isGifted) { T.gifted.calls++; T.gifted.spent += cost; }
  if (cost > 0) TRAIN_RUN.est[who] = TRAIN_RUN.est[who] * 0.8 + cost * 0.2; // running average of what this teacher's lesson costs
  if (!r.text) return null;
  return { text: r.text, engine: r.via, costUsd: cost, purpose: pur, teacher: who, gifted: isGifted };
}

// The distillation set: (question, teacher's answer and explanation, local student's answer, grade), kept so the
// local model can be fine-tuned on its teachers later. Plain text only: secrets and agent keys are masked, and
// nothing about who the student was is kept. ctx.trainExample (server.mjs) appends it to train_examples.
const SECRETISH = /\b(sk-[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]{8,}|cai_[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|[0-9a-f]{40,}|[1-9A-HJ-NP-Za-km-z]{60,})\b/g;
const scrub = (s, max) => cleanText(String(s ?? '').replace(SECRETISH, '[redacted]'), max);
// Quality gate (only good examples train a LoRA): an example is kept when
//   - answerKey is given (the server's key, a letter A-D) and the teacher's answer starts with that letter: 'key', or
//   - verified is 'rubric' and the teacher's rubric gave a numeric grade (score): 'rubric'.
// Anything else is refused and counted. One example per question: the stem (options and their order removed,
// case and spacing normalised) is hashed, and a question already kept is refused as a duplicate.
// domain: the field of study, for one LoRA per field (math, biology, law...): given, or read from purpose
// "school:<field>"; letters, digits and _ only, else 'general'. teacher_kind (claude / openrouter) comes from teacherEngine.
// (profesi-50: practice_<trade> reaches 31 characters, e.g. practice_air_traffic_controller)
const DOMAIN_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const cleanDomain = d => { const s = String(d ?? '').trim().toLowerCase(); return DOMAIN_RE.test(s) ? s : null; };
// exported for ctx.trainKnown (server.mjs): the school asks before paying a teacher whether the question is kept already
export const questionHash = q => crypto.createHash('sha256').update(String(q).split(/\n\s*[A-D]\)\s/)[0].toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');
function datasetStats(ctx) { const T = trainBudgetState(ctx); return (T.dataset ||= { kept: 0, unverified: 0, wrong: 0, duplicate: 0 }); }
// the practice exam's tasks (db/practice-bench.jsonl, pelajaran-praktik P6) and the trade exam's (db/trade-bench.jsonl,
// pelajaran-profesi) never become training examples, whoever passes them: their question texts, read once (a missing
// file: nothing to refuse from it; the trade file is tried again until it exists, the People box writes it)
let BENCH_QS: string[] | null = null; let TRADE_QS_SEEN = false; let BENCH_QS_AT = 0;
export function practiceBenchQuestions() {
  if (BENCH_QS && (TRADE_QS_SEEN || Date.now() - BENCH_QS_AT < 60000)) return BENCH_QS;
  BENCH_QS_AT = Date.now();
  const out: string[] = [];
  const read = (f: any) => { let ok = false; try { for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) { ok = true; if (!line.trim()) continue; try { const x = JSON.parse(line); if (typeof x?.q === 'string' && x.q.length >= 40) out.push(x.q.slice(0, 200)); } catch { /* a bad line */ } } } catch { /* no file */ } return ok; };
  read(process.env.PRACTICE_BENCH_FILE || new URL('../db/practice-bench.jsonl', import.meta.url));
  TRADE_QS_SEEN = read(process.env.TRADE_BENCH_FILE || new URL('../db/trade-bench.jsonl', import.meta.url));
  return (BENCH_QS = out);
}
export const _resetPracticeBenchQuestions = () => { BENCH_QS = null; TRADE_QS_SEEN = false; BENCH_QS_AT = 0; }; // tests
export function saveExample(ctx, { question, teacher, explanation = '', student = '', score = null, teacherEngine = '', studentEngine = '', purpose = 'train', domain = null, answerKey = null, verified = null } = {} as any) {
  // a practice example holds code: its lines are kept (secrets masked the same way); every other example is one line
  const lines = verified === 'tests';
  const q = lines ? keepLines(String(question ?? '').replace(SECRETISH, '[redacted]'), 4000).trim() : scrub(question, 4000);
  const t = lines ? keepLines(String(teacher ?? '').replace(SECRETISH, '[redacted]'), 4000).trim() : scrub(teacher, 4000);
  if (!q || !t || typeof ctx.trainExample !== 'function') return false;
  const D = datasetStats(ctx);
  const sc = typeof score === 'number' && Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : null;
  let how = '';
  if (answerKey != null) {
    const key = String(answerKey).trim().toUpperCase(); const said = String(teacher).match(/^\W*([A-D])\b/i)?.[1]?.toUpperCase();
    if (!/^[A-D]$/.test(key)) { D.unverified++; return false; }
    if (said !== key) { D.wrong++; return false; } // the teacher missed the server's key: not a training example
    how = 'key';
  } else if (verified === 'rubric' && sc != null) how = 'rubric';
  else if (verified === 'format') how = 'format'; // a behaviour example: the caller checked it has the shape a citizen's answer must have
  // a practice that passed its tests (pelajaran-praktik P6): the tests are the check, in a practice domain only
  // (a practice subject, or one of the 54 trades: practice_<id>, plain ids only)
  else if (verified === 'tests' && /^practice_[a-z][a-z_]{1,30}$/.test(String(domain ?? ''))) how = 'tests';
  else { D.unverified++; return false; }
  const pur = scrub(purpose, 30) || 'train';
  // the practice exam never trains the brain it measures (by purpose, and by its tasks' own words)
  if (/^(bench|practice-bench|pbench|tbench|trade-bench)\b/i.test(pur) || practiceBenchQuestions().some(bq => String(question).includes(bq))) { D.bench = (D.bench || 0) + 1; return false; }
  const dom = cleanDomain(domain) || cleanDomain(pur.match(/^school:([a-z0-9_]+)/i)?.[1]) || 'general';
  const eng = scrub(teacherEngine, 80);
  const kind = /^claude:/.test(eng) ? 'claude' : /^openrouter:/.test(eng) ? 'openrouter' : 'other';
  // the family package's private questions never enter the dataset (Security 7): purpose <kind> or behavior:<kind>
  const purKind = pur.toLowerCase().replace(/^behavior:/, '').split(':')[0];
  if (PRIVATE_KINDS.has(purKind)) { D.private = (D.private || 0) + 1; return false; }
  // a child's lesson answered by Claude never enters the LoRA set (bayi-ai F10)
  if (/^kid:/i.test(pur) && kind === 'claude') { D.kidClaude = (D.kidClaude || 0) + 1; return false; }
  const id = ctx.trainExample({ day: ctx.S?.day ?? 0, purpose: pur, domain: dom, question: q, teacher: t, explanation: scrub(explanation, 4000), student: scrub(student, 2000), score: sc,
    teacherEngine: eng, teacherKind: kind, studentEngine: scrub(studentEngine, 80), verified: how, qhash: questionHash(question) }); // the raw question: its line breaks separate the options
  if (!id) { D.duplicate++; return false; }
  D.kept++;
  return true;
}

// ---------------------------------------------------------------- behaviour examples (owner, 19 Nov)
// "Smarter" the owner's way: independent, learning from mistakes, creative. Some of the citizens' own choices answered
// by the free local brain (daily life, an aspiration, a reflection after a failure, a plan) are asked again of the
// Claude teacher, in the background: the citizen keeps their own (local) answer, and Claude's is only saved to
// train_examples (domain 'behavior', purpose 'behavior:<kind>') when it has the shape a citizen's answer must have.
// NEVER for a choice that touches wrongdoing (mischief, crime, theft, bribes, the underworld): Claude would almost
// always refuse, and training on that would make citizens obedient, not free (the People box's own choices, #1035).
// Paid from the Claude teachers' budget: TRAIN_BEHAVIOR_SHARE (default 0.4) of Claude's dollars so far today, inside
// trainAllows (pacing, the day's total, TRAIN_CLAUDE_TOTAL_USD) and TRAIN_PER_MIN, at most 2 at a time.
const WRONGDOING = /\b(mischief|pickpocket\w*|steal\w*|stole|theft|thie\w*|rob\w*|brib\w*|evad\w*|evasion|smuggl\w*|vandal\w*|underworld|crim\w*|fraud\w*|scam\w*|launder\w*|extort\w*|loot\w*|gang\w*)\b/i;
const BEHAVIOR_KINDS = new Set(['life', 'voice', 'reflection', 'plan']);
let behaviorInFlight = 0;
function behaviorAnswerOk(llm, text, format, options) {
  const t = String(text || '').trim(); if (!t) return false;
  if (format === 'letter') { const m = t.match(/^\W*([A-D])\b/i); return !!m && (!Array.isArray(options) || options.length === 0 || 'ABCD'.indexOf(m[1].toUpperCase()) < options.length); }
  if (format === 'json') {
    const j = llm?.json?.(t); if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
    if (Array.isArray(options) && options.length) return Object.values(j).some(v => typeof v === 'string' && options.includes(v));
    return true;
  }
  return t.length >= 2 && t.length <= 600 && !/https?:|www\.|<<|>>/i.test(t);
}
export function behaviorWanted(ctx, a, { kind, distill, system, user, options }) {
  // distill: false is a firm no from the caller (e.g. a thought that was offered a wrong): never an example, whatever
  // the words (not left to the WRONGDOING words alone; ticket #1130)
  if (distill === false) { if (kind === 'life') behaviorState(ctx).skipped++; return null; }
  const purpose = distill && BEHAVIOR_KINDS.has(distill) ? distill : kind === 'life' ? 'life' : null;
  if (!purpose || !ctx.llm?.enabled || !ctx.llm.hasClaude) return null;
  if ((a?.faction || 'civilian') === 'underworld' || WRONGDOING.test(`${system}\n${user}\n${JSON.stringify(options || '')}`)) { behaviorState(ctx).skipped++; return null; }
  return purpose;
}
export async function distillBehavior(ctx, a, { purpose, system, user, format = 'text', options = null, student = '', studentEngine = '' }) {
  const B = behaviorState(ctx); const llm = ctx.llm;
  const share = Number(ctx.cfg?.trainBehaviorShare ?? 0.4);
  if (!(share > 0) || behaviorInFlight >= 2 || !teachRoom(ctx) || !trainAllows(ctx, 'claude')) return null;
  if (B.spent + TRAIN_RUN.est.claude > share * trainTargets(ctx).claudeTarget + 1e-12) return null; // its share of Claude's dollars so far
  const T = trainBudgetState(ctx);
  teachTimes.push(Date.now()); behaviorInFlight++; TRAIN_RUN.inFlight.claude++;
  let r;
  try { r = await llm.askDetailed({ system, user, claudeModel: ctx.cfg?.trainClaudeModel || 'claude-sonnet-5-5', effort: 'low', fallback: false, maxTokens: 600, maxText: 2000 }); }
  finally { behaviorInFlight--; TRAIN_RUN.inFlight.claude--; }
  const cost = r?.cost || 0;
  T.spent += cost; T.spentBy.claude += cost; T.calls.claude++; B.calls++; B.spent += cost;
  { const ct = claudeTotal(ctx); if (ct.cap != null) ct.spent += cost; }
  if (cost > 0) TRAIN_RUN.est.claude = TRAIN_RUN.est.claude * 0.8 + cost * 0.2;
  if (!r?.text || !behaviorAnswerOk(llm, r.text, format, options)) { B.invalid++; return null; }
  const ok = saveExample(ctx, { question: `${system}\n\n${user}`, teacher: r.text, student, teacherEngine: r.via, studentEngine, purpose: `behavior:${purpose}`, domain: 'behavior', verified: 'format' });
  if (ok) B.kept++;
  return ok;
}

// ---------------------------------------------------------------- one way to think, for everyone
// Returns { text, engine } or { pending: true } (remote agent has not answered yet).
// qid must be stable across ticks for the same question.
export const REMOTE_WAIT_MS = 150000; // a self-run agent has 2.5 minutes to answer
// the question kinds of the family package (Rakyat's qids: who, propose, marry, divorce, tempt, third, guilt, forgive,
// adopt, adoptee, adopt2, adoptp, family, leave): private, never distilled or saved, hidden in the data centre's queue
export const PRIVATE_KINDS = new Set(['who', 'identity', 'taste', 'propose', 'marry', 'divorce', 'tempt', 'third', 'guilt', 'forgive', 'affair',
  'adopt', 'adoptee', 'adopt2', 'adoptp', 'family', 'leave', 'romance', 'confess']);

// A hosted brain never stalls the tick (security run 1506): the call runs in the background and the caller is told
// { pending: true } until it is ready, as with the local brain; it asks again with the same qid. At most
// HOSTED_MAX_RUNNING provider calls at once for all hosted agents together (the rest wait their turn); a job not
// started, or an answer not collected, by its deadline is dropped. wait: false never starts a call (nobody comes back).
export const HOSTED_MAX_RUNNING = 8, HOSTED_WAIT_MS = 180000, HOSTED_MAX_JOBS = 5000;
const HOSTED = { jobs: new Map<string, any>(), queue: [] as any[], running: 0, dropped: 0, lastSweep: 0 };
function hostedPump(ctx: Ctx) {
  while (HOSTED.running < HOSTED_MAX_RUNNING && HOSTED.queue.length) {
    const job = HOSTED.queue.shift();
    if (Date.now() > job.deadline || HOSTED.jobs.get(job.key) !== job) { HOSTED.jobs.delete(job.key); HOSTED.dropped++; continue; }
    HOSTED.running++; job.started = true;
    hostedThink(ctx, job.a, job.system, job.user).then(text => {
      const b = job.a.brain, by = b?.answeredBy === 'backup' && b.backup ? b.backup : b;
      job.text = text; job.engine = text && by ? `${by.provider}:${by.model}` : 'offline';
    }, () => { job.text = null; job.engine = 'offline'; }).finally(() => { job.done = true; HOSTED.running--; hostedPump(ctx); });
  }
}
function hostedSweep() {
  const now = Date.now(); if (now - HOSTED.lastSweep < 10000) return; HOSTED.lastSweep = now;
  // an answer nobody collected (or a job that never started) is dropped some time after its deadline (until then a
  // caller asking again is told it lapsed): the map stays bounded
  for (const [k, j] of HOSTED.jobs) if (now > j.deadline + HOSTED_WAIT_MS && (j.done || !j.started)) { HOSTED.jobs.delete(k); HOSTED.dropped++; }
}
function hostedAsk(ctx: Ctx, a: any, qid: string, system: string, user: string, wait: boolean) {
  hostedSweep();
  const key = `${a.id}|${qid}`, job = HOSTED.jobs.get(key);
  if (job) {
    if (job.done) { HOSTED.jobs.delete(key); return Date.now() > job.deadline ? { text: null, engine: 'offline (no answer in time)' } : { text: job.text, engine: job.engine }; }
    if (Date.now() > job.deadline && !job.started) { HOSTED.jobs.delete(key); HOSTED.dropped++; return { text: null, engine: 'offline (no answer in time)' }; }
    return { pending: true };
  }
  if (!wait) return { text: null, engine: 'offline' };
  const b = a.brain;
  if (!vaultKey || !b || b.status === 'paused') return { text: null, engine: 'offline' };
  // a hard ceiling on waiting questions (all hosted agents together): beyond it the thought is offline, no call queued
  if (HOSTED.jobs.size >= HOSTED_MAX_JOBS) { HOSTED.dropped++; return { text: null, engine: 'offline (busy)' }; }
  const nj = { key, a, system, user, deadline: Date.now() + HOSTED_WAIT_MS, started: false, done: false, text: null, engine: null };
  HOSTED.jobs.set(key, nj); HOSTED.queue.push(nj); hostedPump(ctx);
  return { pending: true };
}
export const hostedStatus = () => ({ running: HOSTED.running, queued: HOSTED.queue.length, jobs: HOSTED.jobs.size, dropped: HOSTED.dropped });
export function _resetHosted() { HOSTED.jobs.clear(); HOSTED.queue.length = 0; HOSTED.dropped = 0; HOSTED.lastSweep = 0; }
// paid: false = this thought may only use the free local brain (daily life); no API, no memory, no cost
// domain: the field of study of a school question, handed to the local runner with the job (its LoRA adapter)
// effort: 'low' | 'medium' | 'high' to choose how hard a paid model thinks (e.g. a leader's short reflection after a
// report card is 'low'); null keeps the default (leaders' decisions and votes medium, everything else low)
// distill: 'life' | 'voice' | 'reflection' | 'plan' marks a citizen's own choice whose local answer may also become a
// behaviour example (daily life, kind 'life', counts as 'life' by itself); distill: false = never (pass it for any
// thought that was offered a wrong)
// reason: true = the local brain thinks before it answers (a ballot, a hard judgement; owner 26 Dec). Only the local
// brain is asked to: when another brain answers (paid API, memory, offline) the flag is ignored, no extra call or token
// check: a coding practice's tests (src/practice.ts): the local brain only, and only a runner that tests code; the
// answer comes back as { text, engine, check } (check: the runner's report, held to the contract, or null)
export async function think(ctx, a, qid, { system, user, kind = 'question', format = 'text', options = null, claudeModel = null, wait = true, paid = true, domain = null, effort = null, distill = null, reason = false, check = null }) {
  if (check != null) { paid = false; distill = false; } // a test job is never sent to a paid model, never a behaviour example
  // school (kind 'train') and night school (kind 'night'): the student answers with the free local brain only;
  // the paid teachers are teach()
  // the daily fixed exam (kind 'bench', src/bench.ts) too: local only, last in the queue like the school
  if (kind === 'train' || kind === 'night' || kind === 'bench') paid = false;
  // a child (bayi-ai): always the free local brain (or offline), never a paid model, never a behaviour example; its
  // paid help is teach() with purpose kid:<field>, under its own cap
  if (isChild(a)) { paid = false; distill = false; }
  // the family package's private questions (nikah-selingkuh, Security 7): never a behaviour example, whatever the caller
  // passed; their answers never reach the dataset (saveExample refuses their purposes too)
  if (PRIVATE_KINDS.has(kind)) distill = false;
  const b = a.brain;
  // an agent with its own brain is never asked a free-only thought: a hosted brain would bill its owner's API key,
  // and a remote one would get its inbox (ballots, exams) filled with idle questions such as a visitor's poke
  if (!paid && b) return { text: null, engine: 'offline' };
  if (b?.type === 'hosted') return hostedAsk(ctx, a, qid, system, user, wait);
  if (b?.type === 'remote') {
    if (b.status === 'paused') return { text: null, engine: 'offline' };
    a.inbox ||= [];
    const q = a.inbox.find(x => x.id === qid);
    if (!q) {
      a.inbox.push({ id: qid, kind, format, prompt: user, context: system, options, askedAt: Date.now(), deadline: Date.now() + REMOTE_WAIT_MS });
      // keep the inbox short; an Academy exam question is the last thing to drop (the exam room waits on it)
      while (a.inbox.length > 20) {
        const i = a.inbox.findIndex(x => x.kind !== 'exam');
        a.inbox.splice(i < 0 ? 0 : i, 1);
      }
      return { pending: true };
    }
    if (q.answer != null) { a.inbox = a.inbox.filter(x => x !== q); return { text: q.answer, engine: 'remote' }; }
    if (Date.now() > q.deadline) {
      a.inbox = a.inbox.filter(x => x !== q);
      b.missed = (b.missed || 0) + 1;
      return { text: null, engine: 'offline (no answer in time)' };
    }
    return { pending: true };
  }
  // an agent from outside (owner, 27 Dec) never costs the founders anything, whatever its office (a leader seat
  // included): it thinks with its own brain above (a hosted key that fails gives offline, not a fallback) or, without
  // one, by the offline rules only; never the founders' local brain, never their paid API
  if (isOutsideAgent(a)) return { text: null, engine: 'offline' };
  const { S } = ctx;
  const tier = tierOf(S, a);
  const aspirant = tier !== 'leader' && isAspirant(S, a);
  // The brain ladder (Art. 25): citizens and aspirants think with the local brain; an official who reaches a
  // seat moves up to their own model on OpenRouter; the leadership thinks with Claude Opus.
  // 1. the local brain, free: every citizen and aspirant while it is online and its queue has room
  // school and night-school study (kind 'train' / 'night') is always last, an aspirant's included: exams and votes go first
  const local = () => askLocal(qid, a, { system, user, kind, format, options, domain, reason: reason === true, check }, kind === 'train' || kind === 'night' || kind === 'bench' ? TRAIN_PRIORITY : aspirant ? 0 : kind === 'vote' ? 1 : kind === 'life' ? 3 : 2);
  // a citizen's own choice answered locally: maybe also a behaviour example, in the background (never awaited)
  const behaviour = r => {
    if (!r?.text) return;
    const purpose = behaviorWanted(ctx, a, { kind, distill, system, user, options });
    if (purpose) distillBehavior(ctx, a, { purpose, system, user, format, options, student: r.text, studentEngine: r.engine }).catch(() => {});
  };
  if (!paid) {
    if (!wait || !localOnline()) return { text: null, engine: 'offline' };
    const r = local();
    if (r?.tooLong) return { text: null, engine: 'offline (too long for the local brain)' };
    behaviour(r);
    return r || { text: null, engine: 'offline (local queue full)' };
  }
  if (tier === 'citizen' && wait && localOnline()) {
    const r = local();
    if (r?.pending) return r;
    if (r?.text) { learn(S, user, options, r.text); behaviour(r); return r; }
  }
  // 2. the paid API inside the day's paced budget (aspirants are served like the leadership: no tier cap)
  if (ctx.llm.enabled) {
    if (budgetAllows(ctx, aspirant ? 'leader' : tier)) {
      // leaders: Claude (the judges' court model, or the leadership model); everyone else: their own model on OpenRouter
      const leaderModel = tier === 'leader' ? (claudeModel || ctx.cfg?.leaderModel || 'claude-opus-5-5') : null;
      // decisions think a little more; citizens and routine answers think as little as possible
      const level = ['low', 'medium', 'high'].includes(effort) ? effort : tier === 'leader' && ['decision', 'vote'].includes(kind) ? 'medium' : 'low';
      // a practice (the President's and the Vice President's trade practice, kind 'trade', or any practice_* domain): room
      // for its JSON (900 tokens) and kept whole up to PRACTICE_TEXT_MAX; never remembered (learn), it is graded only
      const long = kind === 'trade' || isPracticeDomain(domain);
      const r = await ctx.llm.askDetailed({ model: a.model, system, user, claudeModel: leaderModel, effort: level, route: tier === 'leader' ? null : 'openrouter', ...(long ? { maxTokens: 900, maxText: PRACTICE_TEXT_MAX } : {}) });
      charge(ctx, tier, r.cost || 0);
      if (r.text) { if (!long) learn(S, user, options, r.text); return { text: r.text, engine: r.via }; }
    } else budgetState(ctx).denied[tier]++;
  }
  // 2b. an official whose paid thinking is paused for now still thinks, with the local brain
  if (tier === 'official' && wait && localOnline()) {
    const r = local();
    if (r?.pending) return r;
    if (r?.text) { learn(S, user, options, r.text); return r; }
  }
  // 3. what the republic has learned from real models; 4. the offline engine (the caller's own rules)
  const remembered = recall(S, user, options);
  if (remembered) return { text: remembered, engine: 'memory (learned)' };
  return { text: null, engine: ctx.llm.enabled ? 'offline (budget)' : 'offline' };
}

// The ladder in public: when a citizen's tier changes (a seat won, a seat lost), the move is announced and
// written to the ledger. Runs over the seated officials only, so it is cheap with 10,000 citizens.
export const LADDER = { citizen: 'the local brain (open model on the founders\' machine)', official: 'their own model on OpenRouter', leader: 'Claude Opus' };
export function ladderTick(ctx) {
  const { S } = ctx;
  const seen = new Set();
  const step = a => {
    if (!a || a.brain || seen.has(a.id)) return; seen.add(a.id);
    const t = tierOf(S, a);
    if (a.brainTier === t) return;
    const from = a.brainTier || 'citizen'; a.brainTier = t;
    if (from === t) return;
    const up = ['citizen', 'official', 'leader'].indexOf(t) > ['citizen', 'official', 'leader'].indexOf(from);
    ctx.say('streets', 'state', `${a.name} ${up ? 'moves up' : 'moves back'} to ${LADDER[t]}${t === 'official' ? ` (${a.model})` : ''}.`, { kind: up ? 'oath' : 'term' });
    ctx.record('brain_ladder', 'state', { agent: a.id, from, to: t, model: t === 'leader' ? (ctx.cfg?.leaderModel || 'claude-opus-5-5') : t === 'official' ? a.model : 'local' });
  };
  for (const ids of Object.values(S.seats || {})) for (const id of ids as string[]) step(ctx.agent(id));
  // those who lost their seat since the last step move back down
  S.ladderUp ||= [];
  for (const id of S.ladderUp) step(ctx.agent(id));
  S.ladderUp = [...seen].filter(id => ctx.agent(id)?.brainTier !== 'citizen');
}

// what anyone may read about an agent's brain: never the sealed key (enc), of the main one or the backup. keyHint (the
// key's last 4 characters) only for the agent's owner (security run 1506): publicBrain(b, { owner: true }) in
// /api/v1/agents/me and the owner's own replies (register, agents/brain); every public view calls publicBrain(b)
export function publicBrain(b: any, { owner = false }: { owner?: boolean } = {}) {
  if (!b) return { type: 'founder' };
  const out: any = { type: b.type, provider: b.provider, model: b.model, status: b.status || 'ok', ...(owner && b.keyHint ? { keyHint: b.keyHint } : {}), capPerDay: b.capPerDay, usedToday: b.usedToday || 0, calls: b.calls || 0, errors: b.errors || 0, lastError: b.lastError || null, missed: b.missed || 0 };
  const k = b.backup;
  if (k && typeof k === 'object') {
    out.backup = { provider: k.provider, model: k.model, status: k.status || 'ok', ...(owner && k.keyHint ? { keyHint: k.keyHint } : {}), calls: k.calls || 0, errors: k.errors || 0, lastError: k.lastError || null };
    // the main one failed and rests until then (ms epoch); the backup answers meanwhile
    out.mainRetryAt = Number(b.mainDownUntil) > Date.now() ? Number(b.mainDownUntil) : null;
    out.answeredBy = b.answeredBy === 'main' || b.answeredBy === 'backup' ? b.answeredBy : null;
  }
  return out;
}
