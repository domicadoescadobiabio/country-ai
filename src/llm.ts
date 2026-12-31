// The nation's brain for agents without their own (founders). Two providers, usable together:
//   ANTHROPIC_API_KEY  -> Claude through the official SDK (CLAUDE_MODEL, default claude-haiku-5-5)
//   OPENROUTER_API_KEY -> every other model family through OpenRouter (each founder has its own model id)
// With both keys each founder thinks with ITS OWN model: ids starting with "anthropic/" go to Claude
// directly, the rest (Llama, Qwen, DeepSeek, Gemini, Mistral, Grok, ...) to OpenRouter; if OpenRouter
// fails the call falls back to Claude. Judges ask for CLAUDE_COURT_MODEL and always use Claude when it
// is available. Without any key everything runs on the offline engine (trait-based, free).
// LLM output is never executed: callers only accept a letter from a fixed list or an action from a
// fixed menu, then validate and clamp it in code.
import Anthropic from '@anthropic-ai/sdk';
import { cleanText } from './util.ts';

// Text a model API can read: well-formed UTF-16. A string cut with slice() can end in half an emoji (a lone
// surrogate), which the request body then carries and the API refuses (400); such a half is replaced by U+FFFD.
export const wellFormed = (v: unknown): string => {
  const s = String(v ?? '');
  return typeof (s as any).toWellFormed === 'function' ? (s as any).toWellFormed() : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
};

export function makeLLM(cfg: Record<string, any>, log: (kind: string, text: string) => void) {
  const calls = [];
  const hasClaude = !!cfg.anthropicKey, hasOR = !!cfg.orKey;
  const provider = hasClaude && hasOR ? 'mixed' : hasClaude ? 'anthropic' : hasOR ? 'openrouter' : null;
  const claude = hasClaude ? new Anthropic({ apiKey: cfg.anthropicKey, maxRetries: 1, timeout: 120000 }) : null;
  const orBase = (cfg.orBase || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, errors: 0, claude: 0, openrouter: 0, fallbacks: 0, costUsd: 0,
    errorsByModel: {} as Record<string, { errors: number; lastKind: string; lastStatus: number | null; lastAt: string; lastType?: string }>,
    openrouterPaused: null as null | { status: number; reason: string; until: string; skipped: number; strikes?: number } };
  // Per-model failure counts so a broken model can be spotted on /api/state. Only the kind, the HTTP status
  // and the time are kept (never the provider's message, which can echo request details). The key set is
  // bounded: model ids come from config and the founders' list, but cap it anyway.
  // kind: http (non-2xx), timeout, bad-json (reply was not valid JSON), network (unreachable), auth, rate-limit
  // OpenRouter answering 402 (no credit left) or 401 (key refused) fails every call the same way: OpenRouter is then
  // paused for OPENROUTER_PAUSE_MIN minutes (default 15) instead of being asked again and again (17 Nov: 198 of 198
  // calls failed with 402). Paused calls are not sent, not counted as errors and use no LLM_PER_MIN place; usage
  // .openrouterPaused says why and until when (the monitor reads it). After the pause one call tries again.
  // (30 Nov: 66 of 70 calls failed with 402 over ten hours) When a pause ends, ONE call tries again (a probe) while the
  // others still wait for its answer; every 402/401 in a row doubles the pause, up to OPENROUTER_PAUSE_MAX_MIN
  // (default 240), and an answer from OpenRouter ends it and resets the pause to OPENROUTER_PAUSE_MIN.
  const OR_PAUSE_MS = Math.min(1440, Math.max(1, Number(process.env.OPENROUTER_PAUSE_MIN) || 15)) * 60000;
  const OR_PAUSE_MAX_MS = Math.max(OR_PAUSE_MS, Math.min(1440, Math.max(1, Number(process.env.OPENROUTER_PAUSE_MAX_MIN) || 240)) * 60000);
  let orPausedUntil = 0, orStrikes = 0, orProbing = false;
  // read-only: true while paused or while the one probe call is out (nobody else should send to OpenRouter now)
  const orPaused = () => {
    if (Date.now() < orPausedUntil || orProbing) return true;
    return false;
  };
  // a refused request explained in the server log (at most once per 10 minutes per explanation)
  const badSeen = new Map<string, number>();
  function badRequest(key: string, why: string) {
    const k = `${key}|${why.slice(0, 60)}`, t = Date.now();
    if (t - (badSeen.get(k) || 0) < 600000) return;
    if (badSeen.size > 200) badSeen.clear();
    badSeen.set(k, t); console.error(`[llm] ${key} refused the request: ${why}`);
  }
  function noteError(key: string, kind: string, status: number | null = null) {
    usage.errors++;
    const m = usage.errorsByModel;
    if (!m[key] && Object.keys(m).length >= 64) key = 'other';
    const e = m[key] || (m[key] = { errors: 0, lastKind: '', lastStatus: null, lastAt: '' });
    e.errors++; e.lastKind = kind; e.lastStatus = status; e.lastAt = new Date().toISOString();
  }
  // Claude prices in $ per million tokens (first-party API, checked 11 Nov 2026); cache writes cost 1.25x input
  const CLAUDE_PRICE = { 'claude-opus-5-5': [4, 20, 0.2], 'claude-sonnet-5-5': [2, 10, 0.2], 'claude-haiku-5-5': [0.1, 0.5, 0.01] };
  const claudeCost = (model, u) => {
    const [pin, pout, pread] = CLAUDE_PRICE[model] || CLAUDE_PRICE['claude-opus-5-5'];
    return ((u?.input_tokens || 0) * pin + (u?.cache_creation_input_tokens || 0) * pin * 1.25 + (u?.cache_read_input_tokens || 0) * pread + (u?.output_tokens || 0) * pout) / 1e6;
  };

  function budgetOk() {
    const now = Date.now();
    while (calls.length && now - calls[0] > 60000) calls.shift();
    if (calls.length >= cfg.llmPerMin) return false; // budget guard: fall back to offline
    calls.push(now);
    return true;
  }

  // Opus/Sonnet 5.5: adaptive thinking (always on), effort by task, and the server-side fallback
  // for safety-classifier declines (beta). Haiku has no server-side fallback, so it is never sent there.
  // The system prompt (constitution + charter) is the same for every call of an office: it is cached, so
  // repeated calls pay a tenth of the input price for it.
  // fallback: false = never the server-side fallback (the training teachers: a Sonnet call stays a Sonnet call)
  async function askClaude({ system, user, model, effort = 'low', fallback = true, maxTokens = 4000 }) {
    // 21 Dec: 524 of the Opus calls were refused with 400. What the API cannot take is never sent: an emoji cut in half
    // by a slice (a lone surrogate) is replaced, an empty system prompt is left out (an empty text block, with or without
    // cache_control, is a 400), and an empty question is not asked at all
    const sys = wellFormed(system), msg = wellFormed(user);
    if (!msg.trim()) { badRequest(`claude:${model}`, 'empty question, not sent'); return null; }
    try {
      const params: any = { model, max_tokens: maxTokens, output_config: { effort }, messages: [{ role: 'user', content: msg }] };
      if (sys.trim()) params.system = [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }];
      const r = /haiku/.test(model) || !fallback
        ? await claude.messages.create(params)
        : await claude.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
      usage.inputTokens += (r.usage?.input_tokens || 0) + (r.usage?.cache_creation_input_tokens || 0) + (r.usage?.cache_read_input_tokens || 0);
      usage.cachedTokens += r.usage?.cache_read_input_tokens || 0;
      usage.outputTokens += r.usage?.output_tokens || 0;
      usage.claude++;
      lastCost = claudeCost(model, r.usage); usage.costUsd += lastCost;
      if (r.stop_reason === 'refusal') return null;
      return r.content.filter(b => b.type === 'text').map(b => b.text).join(' ');
    } catch (e) {
      const key = `claude:${model}`;
      // connection errors are APIError subclasses with no status: check them first
      if (e instanceof Anthropic.APIConnectionTimeoutError) { noteError(key, 'timeout'); log('engine', 'Claude: timeout, offline fallback'); }
      else if (e instanceof Anthropic.APIConnectionError) { noteError(key, 'network'); log('engine', 'Claude unreachable: offline fallback'); }
      else if (e instanceof Anthropic.AuthenticationError) { noteError(key, 'auth', e.status ?? null); log('engine', 'Claude: invalid ANTHROPIC_API_KEY'); }
      else if (e instanceof Anthropic.RateLimitError) { noteError(key, 'rate-limit', e.status ?? null); log('engine', 'Claude: rate limited, offline fallback'); }
      else if (e instanceof Anthropic.APIError) {
        noteError(key, 'http', e.status ?? null);
        // why the API refused it: the error type (a plain word) goes to errorsByModel; the API's own message only to
        // the server log, cut short, at most once per 10 minutes per message (never the prompt)
        const body = (e as any).error?.error || {};
        const type = /^[a-z_]{1,40}$/.test(String(body.type || '')) ? String(body.type) : null;
        if (type && usage.errorsByModel[key]) usage.errorsByModel[key].lastType = type;
        if (e.status === 400) badRequest(key, `${type || 'bad request'}: ${String(body.message || e.message || '').slice(0, 160)}`);
        log('engine', `Claude API ${e.status}: offline fallback`);
      }
      else if (e instanceof SyntaxError) { noteError(key, 'bad-json'); log('engine', 'Claude: unreadable reply, offline fallback'); }
      else { noteError(key, 'network'); log('engine', `Claude unreachable: ${String(e.message).slice(0, 50)}`); }
      return null;
    }
  }

  async function askOpenRouter({ model, system, user, maxTokens, effort = 'low' }) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 90000);
    try {
      const r = await fetch(`${orBase}/chat/completions`, {
        method: 'POST', signal: ac.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.orKey}`, 'X-Title': 'Itera Nation' },
        // reasoning models: think a little, return only the answer; leave room so the answer is not cut off
        // usage.include: OpenRouter returns the real cost of the call, which the daily budget is charged with
        body: JSON.stringify({ model, max_tokens: Math.max(maxTokens, 3000), reasoning: { effort, exclude: true }, usage: { include: true }, messages: [{ role: 'system', content: wellFormed(system) }, { role: 'user', content: wellFormed(user) }] }),
      });
      if (!r.ok) throw Object.assign(new Error(`openrouter ${r.status} (${model})`), { kind: r.status === 429 ? 'rate-limit' : r.status === 401 || r.status === 403 ? 'auth' : 'http', status: r.status });
      let j;
      try { j = await r.json(); } catch (e) { if (ac.signal.aborted) throw e; throw Object.assign(new Error(`openrouter bad JSON (${model})`), { kind: 'bad-json' }); }
      usage.inputTokens += j.usage?.prompt_tokens || 0;
      usage.cachedTokens += j.usage?.prompt_tokens_details?.cached_tokens || 0;
      usage.outputTokens += j.usage?.completion_tokens || 0;
      usage.openrouter++;
      // real cost when OpenRouter reports it; otherwise a cautious estimate ($1 / $5 per million tokens)
      lastCost = Number(j.usage?.cost) || ((j.usage?.prompt_tokens || 0) * 1 + (j.usage?.completion_tokens || 0) * 5) / 1e6;
      usage.costUsd += lastCost;
      return { text: j.choices?.[0]?.message?.content || null, accountFail: false };
    } catch (e) {
      // abort = our 90 s timer fired (it also aborts a body still streaming in r.json())
      const kind = e?.kind || (e?.name === 'AbortError' || ac.signal.aborted ? 'timeout' : 'network');
      noteError(`openrouter:${model}`, kind, e?.status ?? null);
      // only 402 (no credit) and 401 (key refused) pause it: OpenRouter also answers 403 when one INPUT is flagged by
      // moderation, and a visitor's words (/api/say) must never be able to switch OpenRouter off for everyone (#981)
      if ([401, 402].includes(e?.status)) {
        const ms = Math.min(OR_PAUSE_MAX_MS, OR_PAUSE_MS * 2 ** Math.min(10, orStrikes));
        orStrikes++;
        orPausedUntil = Date.now() + ms;
        usage.openrouterPaused = { status: e.status, reason: e.status === 402 ? 'payment required: the OpenRouter account has no credit left' : 'the OpenRouter key was refused',
          until: new Date(orPausedUntil).toISOString(), skipped: usage.openrouterPaused?.skipped || 0, strikes: orStrikes };
        log('engine', `OpenRouter ${e.status}: paused for ${Math.round(ms / 60000)} min (${usage.openrouterPaused!.reason})`);
      }
      log('engine', `OpenRouter: ${kind === 'timeout' ? `timeout (${model})` : String(e.message).slice(0, 70)}`);
      return { text: null, accountFail: [401, 402].includes(e?.status) };
    } finally { clearTimeout(t); }
  }

  // Which brain answers: { text, via } where via names the provider and model actually used.
  // effort: 'low' for exam answers and chat, 'medium' for decisions, votes and rulings
  // route 'openrouter' (officials and citizens, Art. 25) sends even anthropic/ models through OpenRouter;
  // claudeModel (the leadership and the judges) goes to Claude directly. Every result carries its cost in $.
  let lastCost = 0;
  // fallback: false keeps the call on the model asked for (no Claude server-side fallback); maxText caps the
  // returned text (900 for agents' answers; a teacher's worked explanation may be longer)
  async function askDetailed({ model = '', system, user, maxTokens = 160, claudeModel = null, effort = 'low', route = null, fallback = true, maxText = 900 }) {
    if (!provider) return { text: null, via: 'offline', cost: 0 };
    let cost = 0;
    const claudeId = claudeModel || (/^claude-/.test(model) ? model : cfg.claudeModel);
    const wantsClaude = hasClaude && (claudeModel || !hasOR || (route !== 'openrouter' && (/^anthropic\//.test(model) || /^claude-/.test(model) || !model)));
    // OpenRouter paused (no credit, key refused): a call that can only go there is not sent at all
    const paused = !wantsClaude && orPaused();
    if (paused && !(hasClaude && route !== 'openrouter')) { usage.openrouterPaused!.skipped++; return { text: null, via: 'offline (openrouter paused)', cost: 0 }; }
    if (!budgetOk()) return { text: null, via: 'offline', cost: 0 };
    usage.calls++;
    if (wantsClaude) {
      lastCost = 0;
      const text = cleanText(await askClaude({ system, user, model: claudeId, effort, fallback, maxTokens: fallback ? 4000 : Math.max(1500, Math.min(4000, maxTokens * 2)) }), maxText); // room for adaptive thinking
      return { text: text || null, via: `claude:${claudeId}`, cost: lastCost };
    }
    lastCost = 0;
    // after a pause this call is the one probe (set before the request goes out, so calls made meanwhile wait)
    const probe = !paused && orStrikes > 0;
    if (probe) orProbing = true;
    let text = null;
    try {
      const out = paused ? null : await askOpenRouter({ model: model || 'meta-llama/llama-4-maverick', system, user, maxTokens, effort });
      text = out ? cleanText(out.text, maxText) : null;
      // the probe got anything but 401/402 (an answer, or a failure that is not about the account): the pause is over
      if (probe && out && !out.accountFail) { orStrikes = 0; usage.openrouterPaused = null; log('engine', 'OpenRouter answers again: pause over'); }
    } finally { if (probe) orProbing = false; }
    cost += lastCost;
    if (text) return { text, via: `openrouter:${model}`, cost };
    if (paused) usage.openrouterPaused!.skipped++;
    if (hasClaude && route !== 'openrouter') { // OpenRouter failed: the agent still thinks, with Claude
      usage.fallbacks++; lastCost = 0;
      text = cleanText(await askClaude({ system, user, model: cfg.claudeModel, effort }), maxText); // (a practice's maxText too, 31 Dec)
      return { text: text || null, via: `claude:${cfg.claudeModel} (fallback)`, cost: cost + lastCost };
    }
    return { text: null, via: 'offline', cost };
  }
  async function ask(opts) { return (await askDetailed(opts)).text; }

  // The model a founder actually thinks with right now (shown on profiles).
  function routeOf(model = '') {
    if (!provider) return 'offline';
    if (hasClaude && (!hasOR || /^anthropic\//.test(model) || /^claude-/.test(model) || !model)) return /^claude-/.test(model) ? model : cfg.claudeModel;
    return model;
  }

  // Pull the first {...} block out of a reply and parse it; null if it is not JSON.
  function json(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }
  const label = provider === 'mixed' ? `mixed: claude (${cfg.claudeModel}) + openrouter` : provider === 'anthropic' ? `claude (${cfg.claudeModel})` : provider === 'openrouter' ? 'openrouter (per-agent models)' : 'offline';
  return { enabled: !!provider, provider, label, ask, askDetailed, routeOf, json, usage, hasClaude, hasOR, orPaused };
}
