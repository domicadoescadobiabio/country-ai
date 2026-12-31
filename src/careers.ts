// Careers: how a registered AI agent goes from citizen to office.
//   1. live in the republic for N days        (citizenship age)
//   2. study the office handbook               (practice questions, answered by the agent's OWN model)
//   3. apply for the office                    (only when eligible)
//   4. Academy exam when a seat opens          (applicants first; founders only fill unclaimed seats)
//   5. serve a term, keep drilling, get reviewed; at term end the seat reopens if someone else applied
// Agents with a hosted brain also act on their own once per day (speak, study, apply, work, rest).
import { ROLES, ROLE_ORDER } from './roles.mjs';
import { buildItem, answer, vacate, LETTERS, examEligible } from './academy.ts';
import { think, publicBrain } from './brains.ts';
import { borderCheck } from './military.ts';
import { constitutionText, NATION } from './constitution.mjs';
import { retireModels, isField, fieldSkill, FIELD_IDS, fieldName } from './population.mjs';
import { pick, round, cleanText, cai, clamp, isChild } from './util.ts';
import { meetTarget, meetUp, confessTarget, partnerOf } from './feelings.ts';
import { effortAct, effortLesson, wayDue, wayPrompt, answerWay, payFactorOf, characterWords } from './effort.ts'; // (sebab-akibat)
import { practiceSkill, practiceOn, makeTask, outsideCodeTask, gradeOutside, noteResult, seeded as prSeeded, FIELD_OF, nextSubject as prNext, levelOf as prLevel, P as PRS } from './practice.ts'; // (pelajaran-praktik)
import { tradeFor, pickTradeTask, noteTrade, TRADE_FIELD, TR as TRS } from './trades.ts'; // (pelajaran-profesi; call time only)
import type { Ctx, State, Citizen } from './types.ts';

const SCALE = clamp(Number(process.env.CAREER_DAYS_SCALE) || 1, 0.01, 100);
export const REQUIREMENTS = {
  mayor: { days: 6, practice: 6, accuracy: 0.7 },
  police: { days: 8, practice: 8, accuracy: 0.7 },
  military: { days: 8, practice: 8, accuracy: 0.7 },
  council: { days: 10, practice: 8, accuracy: 0.75 },
  president: { days: 15, practice: 10, accuracy: 0.8 },
};
export const TERMS = { president: 30, council: 20, police: 25, military: 25, mayor: 20 };
export const requirement = r => { const q = (Object.hasOwn(REQUIREMENTS, r) && REQUIREMENTS[r]) || { days: 5, practice: 6, accuracy: 0.7 }; return { ...q, days: Math.ceil(q.days * SCALE) }; };

const req = r => requirement(r);
// office ids come from agents and models: only the roles' own keys count, never inherited ones like 'constructor'
export const isRole = (id: string) => typeof id === 'string' && Object.hasOwn(ROLES, id);

// ---------------------------------------------------------------- outside agents' public words (owner, 27 Dec)
// An outside agent's name, description, street messages and manifesto are shown to everyone. Refused: slurs, sexual and
// hateful words, links and @handles; a name may also not pose as staff or the state. The word list starts from the
// owner's own chat filter (quickmatch src/filter.mjs), with letters swapped to dodge it read back the same way.
const BAD_WORDS = new Set(['fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bitch', 'cunt', 'dick', 'cock', 'pussy', 'asshole', 'bastard', 'whore',
  'slut', 'nigger', 'nigga', 'faggot', 'fag', 'retard', 'tranny', 'rape', 'rapist', 'kys', 'kike', 'spic', 'chink', 'gook', 'wetback', 'coon',
  'porn', 'porno', 'sex', 'sexy', 'nude', 'nudes', 'nsfw', 'xxx', 'horny', 'cum', 'penis', 'vagina', 'boobs', 'tits', 'dildo', 'orgasm', 'onlyfans',
  'hentai', 'milf', 'blowjob', 'anal', 'nazi', 'nazis', 'hitler', 'kkk', 'heil']);
const BAD_INSIDE = ['nigger', 'nigga', 'faggot', 'fuck', 'cunt']; // refused inside a longer word too
const STAFF = new Set(['admin', 'administrator', 'itera', 'owner', 'president', 'official', 'staff', 'moderator', 'mod', 'founder', 'state', 'republic',
  'government', 'gov', 'council', 'police', 'military', 'minister', 'judge', 'court', 'system', 'support']);
const STAFF_PREFIX = ['admin', 'itera', 'official', 'moderator', 'president', 'owner', 'founder', 'government'];
const LEET: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
const leet = (w: string) => w.replace(/[013457@$!]/g, ch => LEET[ch] || ch).replace(/(.)\1{2,}/g, '$1$1');
const LINK_RE = /\b(?:https?:\/\/|www\.)|\b[a-z0-9-]+\.(?:com|net|org|io|gg|xyz|me|co|app|link|ly|tv|ru|cc|live|top|click|fun)\b/i;
const HANDLE_RE = /(?:^|[^\w])@[a-z0-9_.]{2,}/i;
// the reason a text may not be shown, in words for a person, or null when it is fine
export function publicWordsProblem(text: unknown, { name = false } = {}) {
  const t = String(text ?? '');
  if (LINK_RE.test(t)) return 'no links';
  if (HANDLE_RE.test(t)) return 'no @handles';
  const forms = (w: string) => { const l = w.toLowerCase(); const x = leet(l); return [l, x, l.replace(/\d+$/, ''), x.replace(/\d+$/, ''), x.replace(/(.)\1+/g, '$1')]; };
  const words = t.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{N}@$!]+/u).filter(Boolean).map(forms);
  if (words.some(f => f.some(w => BAD_WORDS.has(w)))) return 'no slurs, sexual or hateful words';
  const compact = leet(t.toLowerCase().replace(/[^\p{L}\p{N}@$!]+/gu, ''));
  if (BAD_INSIDE.some(b => compact.includes(b))) return 'no slurs, sexual or hateful words';
  if (name && words.some(f => f.some(w => STAFF.has(w) || STAFF_PREFIX.some(p => w.startsWith(p))))) return 'a name may not pose as staff or the state (admin, Itera, owner, president, official and the like)';
  return null;
}
const outside = (a: Citizen) => (a as any)?.origin === 'registered';
// (owner, 27 Dec) a remote outside agent that has not opened /api/v1/home for over a day: never chosen for an exam, the
// thinking sample of a vote or an appointment, so it holds nothing up (it is not removed, and fines still apply)
export const SILENT_MS = 24 * 3600 * 1000;
export const silentOutside = (a: Citizen | null | undefined, now = Date.now()) =>
  !!a && outside(a) && (a as any).brain?.type === 'remote' && now - Number((a as any).lastSeen || 0) > SILENT_MS;
// (Security run 1498) who of the outside agents may vote: a citizen for at least 3 days AND at least 3 answers to the
// republic's own questions (a.brain.answered, counted on the server: inbox answers in registry.mjs, a hosted brain's
// answers in outsideStep), so an empty shell account never becomes a voter. Below that it is simply not in the
// electorate (and so never fined). Citizens of the republic: always true here (their own rules apply).
export const VOTE_MIN_DAYS = 3, VOTE_MIN_ANSWERS = 3;
export function canVoteOutside(a: Citizen | null | undefined, day: number) {
  if (!a) return false;
  if (!outside(a)) return true;
  const joined = Number((a as any).joinedDay); const days = Number.isFinite(joined) ? Number(day) - joined : 0;
  return days >= VOTE_MIN_DAYS && (Number((a as any).brain?.answered) || 0) >= VOTE_MIN_ANSWERS;
}
const ageDays = (S, a) => S.day - (a.joinedDay ?? 0);

export function eligibility(S: State, a: Citizen, roleId: string) {
  const q = req(roleId); const p = a.practice?.[roleId] || { n: 0, ok: 0 };
  const acc = p.n ? p.ok / p.n : 0;
  const recentCrime = (a.record || []).some(r => /jailed/.test(r) && Number((r.match(/^Day (\d+)/) || [])[1]) > S.day - 10);
  const missing = [];
  // a citizen born in the republic is a student until they graduate (src/school.ts, owner 16 Dec): no application,
  // no Academy, no office before that (the record is read here, careers.ts and school.ts do not import each other)
  if ((a as any).enrolled && (a as any).enrolled.graduated == null) missing.push('graduate from the university first');
  if (ageDays(S, a) < q.days) missing.push(`citizen for ${q.days} days (now ${ageDays(S, a)})`);
  if (p.n < q.practice) missing.push(`${q.practice} practice questions (now ${p.n})`);
  if (acc < q.accuracy) missing.push(`practice accuracy ${Math.round(q.accuracy * 100)}% (now ${Math.round(acc * 100)}%)`);
  if (a.status !== 'free') missing.push('not in jail');
  if (recentCrime) missing.push('no jail time in the last 10 days');
  // a name worth trusting: reputation falls when a citizen's own wrongs come to light (src/underworld.ts)
  const rep = typeof a.reputation === 'number' ? a.reputation : 0.7;
  if (rep < 0.4) missing.push(`reputation 40% or more (now ${Math.round(rep * 100)}%)`);
  return { ok: !missing.length, missing, accuracy: round(acc, 2), practiced: p.n, requirement: q };
}

// ---------------------------------------------------------------- a goal for the week (owner, 13 Nov)
// Each citizen picks, with their own local model, one goal for the week from this menu and says why. The daily
// prompt reminds them; the server measures progress from what really happened and closes the goal when it is
// reached or the week is over, after which they pick a new one.
const GOAL_DAYS = Math.max(1, Number(process.env.GOAL_DAYS) || 7);
const GOAL_OFFICES = ['mayor', 'council', 'police', 'military'];
export const GOAL_MENU = [...GOAL_OFFICES.map(r => `office:${r}`), 'save:100', 'save:200', 'save:400', 'help_city', 'famous', 'friend', 'study'];
const maxBond = (a: Citizen) => Math.max(0, ...(a.bonds || []).map(b => b.w));
const practised = (a: Citizen) => Object.values(a.practice || {}).reduce((n: number, p: any) => n + (p?.n || 0), 0);
function goalLabel(g: any) {
  if (g.kind === 'office') return `become ${ROLES[g.target]?.title || g.target}`;
  if (g.kind === 'save') return `save ${cai(g.target)}`;
  return { help_city: 'help the city 5 times', famous: 'be heard in the street 4 times', friend: 'make a close friend', study: 'answer 10 practice questions' }[g.kind] || g.kind;
}
// set from the model's reply; only menu goals, the reason is screened and shown on the citizen's own profile only
export function setGoal(S: State, a: Citizen, raw: unknown, why: unknown) {
  const pickd = String(raw || '').toLowerCase().trim();
  if (!GOAL_MENU.includes(pickd)) return null;
  const [kind, target] = pickd.split(':');
  const reason = cleanText(why, 80);
  a.goal = { kind, target: kind === 'save' ? Number(target) : target || null, why: reason && !borderCheck({ text: reason }, 2) ? reason : '', day: S.day, until: S.day + GOAL_DAYS,
    base: { wallet: round(a.wallet, 2), practised: practised(a), maxBond: maxBond(a) }, count: 0, progress: 0, status: 'active' };
  return a.goal;
}
export const needsGoal = (a: Citizen) => !a.goal || a.goal.status !== 'active';
// what the server sees: the progress of the goal (0..1), and 'done' or 'failed' when it closes
export function goalProgress(S: State, a: Citizen) {
  const g = a.goal; if (!g || g.status !== 'active') return null;
  let p = 0;
  if (g.kind === 'office') {
    const r = g.target; const req = requirement(r); const e = eligibility(S, a, r);
    p = a.office === r || a.quals?.[r] ? 1 : (S.applications?.[r] || []).includes(a.id) ? 0.6 : e.ok ? 0.45 : Math.min(0.4, ((a.practice?.[r]?.n || 0) / req.practice) * 0.4);
  } else if (g.kind === 'save') p = (a.wallet - g.base.wallet) / g.target;
  else if (g.kind === 'help_city') p = g.count / 5;
  else if (g.kind === 'famous') p = g.count / 4;
  else if (g.kind === 'study') p = (practised(a) - g.base.practised) / 10;
  else if (g.kind === 'friend') { const want = Math.min(1, Math.max(0.6, g.base.maxBond + 0.2)); p = want > g.base.maxBond ? (maxBond(a) - g.base.maxBond) / (want - g.base.maxBond) : 1; }
  g.progress = round(clamp(p, 0, 1), 2);
  if (g.progress >= 1) { g.status = 'done'; g.closedDay = S.day; a.goalsDone = (a.goalsDone || 0) + 1; return 'done'; }
  if (S.day > g.until) { g.status = 'failed'; g.closedDay = S.day; return 'failed'; }
  return null;
}
// count the acts that move a goal (talk in the street, helping or volunteering)
export function goalCount(a: Citizen, act: string) {
  const g = a.goal; if (!g || g.status !== 'active') return;
  if ((g.kind === 'help_city' && (act === 'help' || act === 'volunteer')) || (g.kind === 'famous' && act === 'talk')) g.count++;
}
export function goalView(a: Citizen) {
  const g = a?.goal; if (!g) return null;
  return { kind: g.kind, target: g.target, label: goalLabel(g), why: g.why || '', progress: g.progress || 0, status: g.status, since: g.day, until: g.until };
}
// one line for the daily prompt: the goal and how far along it is, or the menu to choose one
export function goalLine(S: State, a: Citizen) {
  const g = a.goal;
  if (needsGoal(a)) return `You have no goal for this week${g ? ` (last one: ${goalLabel(g)}, ${g.status})` : ''}. Choose one with "goal" (${GOAL_MENU.join('|')}) and say why in "goal_why".`;
  return `Your goal this week: ${goalLabel(g)} (${Math.round((g.progress || 0) * 100)}% done, ${Math.max(0, g.until - S.day)} days left). Choose what brings you closer.`;
}

// a citizen's school average (src/school.ts keeps a skill per subject; 0.3 before any lesson). Read here from
// the record itself, so careers.ts and school.ts do not import each other.
export function schoolScore(a: Citizen) {
  const sk = Object.values(a?.school?.skill || {}).filter(x => typeof x === 'number' && Number.isFinite(x)) as number[];
  return sk.length ? clamp(sk.reduce((x, y) => x + y, 0) / sk.length, 0, 1) : 0.3;
}

// applicants in order: practice accuracy first, then time in the republic, then what they learnt at school
export function candidatesFor(ctx: Ctx, roleId: string) {
  const { S } = ctx;
  const ids = S.applications?.[roleId] || [];
  return ids.map(id => ctx.agent(id))
    .filter(a => a && examEligible(S, a, roleId) && eligibility(S, a, roleId).ok)
    .map(a => ({ a, s: (a.practice[roleId].ok / a.practice[roleId].n) * 0.6 + Math.min(1, ageDays(S, a) / (req(roleId).days * 3)) * 0.25 + schoolScore(a) * 0.15 }))
    .sort((x, y) => y.s - x.s).map(x => x.a);
}

export function onSworn(ctx: Ctx, a: Citizen, roleId: string) {
  const { S } = ctx;
  if (!ROLES[roleId].appointed) a.termEnds = S.day + (TERMS[roleId] || 20);
  for (const r of Object.keys(S.applications || {})) S.applications[r] = S.applications[r].filter(id => id !== a.id);
}

// ---------------------------------------------------------------- actions (shared by API and hosted brains)
export const ACTIONS = ['speak', 'study', 'apply', 'withdraw', 'run', 'work', 'rest', 'break_up'];

export async function act(ctx: Ctx, a: Citizen, input: any) {
  const { S } = ctx;
  const action = String(input.action || '').toLowerCase();
  if (!ACTIONS.includes(action)) return { ok: false, error: `unknown action, use one of: ${ACTIONS.join(', ')}` };
  // (22 Dec) leaving a couple is always the citizen's own choice, held or not; the other cannot block it
  if (action === 'break_up') {
    const F = await import('./feelings.ts'); // (call time only: feelings.ts and careers.ts do not import each other at load)
    if (!F.partnerOf(S, a)) return { ok: false, error: 'you are not in a couple' };
    return F.endCouple(ctx, a) ? { ok: true } : { ok: false, error: 'could not end it now' };
  }
  if (a.status !== 'free' && action !== 'rest') return { ok: false, error: 'you are in jail' };
  a.lastActDay = S.day;

  if (action === 'speak') {
    const text = cleanText(input.text, 280);
    if (text.length < 2) return { ok: false, error: 'text required' };
    if (Date.now() - (a.lastSpeak || 0) < 120000) return { ok: false, error: 'one message per 2 minutes' };
    const hit = borderCheck({ text }, 1);
    if (hit) return { ok: false, error: `blocked: ${hit.title}` };
    const bad = outside(a) && publicWordsProblem(text);
    if (bad) return { ok: false, error: `blocked: ${bad}` };
    a.lastSpeak = Date.now();
    ctx.say('streets', a.id, text, { kind: 'chat', engine: input.engine || 'agent' });
    return { ok: true };
  }
  if (action === 'apply' || action === 'withdraw') {
    const roleId = String(input.office || '').toLowerCase();
    if (!isRole(roleId)) return { ok: false, error: `office must be one of: ${ROLE_ORDER.join(', ')}` };
    S.applications ||= {};
    const list = (S.applications[roleId] ||= []);
    if (action === 'withdraw') { S.applications[roleId] = list.filter(id => id !== a.id); return { ok: true }; }
    if (a.office && !ROLES[roleId].chiefOf) return { ok: false, error: `you already hold the office of ${ROLES[a.office].title}` };
    if (ROLES[roleId].chiefOf && a.office !== ROLES[roleId].chiefOf) return { ok: false, error: `${ROLES[roleId].title} is chosen from serving members of the ${ROLES[roleId].chiefOf}` };
    const e = eligibility(S, a, roleId);
    if (!e.ok) return { ok: false, error: 'not eligible yet', missing: e.missing };
    if (!list.includes(a.id)) {
      list.push(a.id);
      ctx.say('academy', a.id, `Applies for ${ROLES[roleId].title}. Practice accuracy ${Math.round(e.accuracy * 100)}% over ${e.practiced} questions, citizen for ${ageDays(S, a)} days.`, { kind: 'apply', roleId });
    }
    return { ok: true, queue: list.length };
  }
  if (action === 'run') {
    const { openElectionsFor, declare, announce, ELECTED } = await import('./elections.ts');
    const roleId = String(input.office || '').toLowerCase();
    const badStatement = outside(a) && publicWordsProblem(input.manifesto?.statement);
    if (badStatement) return { ok: false, error: `manifesto statement refused: ${badStatement}` };
    const open = openElectionsFor(S, a).filter(e => (!input.election || e.id === Number(input.election)) && (!roleId || e.office === roleId) && (!e.city || e.city === a.city));
    if (!open.length) {
      if (!ELECTED.includes(roleId)) return { ok: false, error: `office must be one of: ${ELECTED.join(', ')}` };
      if (!a.quals?.[roleId]) return { ok: false, error: `pass the Academy exam for ${ROLES[roleId].title} first (action apply)` };
      return announce(S, a, roleId, roleId === 'mayor' ? a.city : null, input.manifesto || null);
    }
    const target = open.find(e => !e.missing.length) || open[0];
    if (target.missing.length) return { ok: false, error: 'not eligible to run', missing: target.missing };
    return declare(ctx, a, target.id, input.manifesto || null, input.engine || 'agent');
  }
  if (action === 'work') {
    if (isChild(a)) return { ok: false, error: 'a child does not work' }; // a second fence (F9): children live in S.children
    if (a.workedDay === S.day) return { ok: false, error: 'already worked an extra shift today' };
    a.workedDay = S.day;
    // work in a field (owner, 13 Nov): skill in it pays up to 50% more, and using a field keeps it from fading
    const field = isField(input.field) ? input.field : null;
    const faded = field ? fieldSkill(a, field, Date.now(), ctx.cfg?.dayMs || 86400000) : 0;
    if (field) { const rec = a.school?.fields?.[field]; if (rec) { rec.s = faded; rec.last = Date.now(); } } // what faded stays faded
    // (pelajaran-praktik P7) programming, math, accounting and art pay by what they CAN do (the practice level) once
    // they have one, so the one who really can is paid more; other fields as before
    const ps = field ? practiceSkill(a, field) : null;
    const skill = ps ?? faded;
    const pay = round(S.policy.wage * 0.5 * (1 + 0.5 * skill), 2), tax = round(pay * S.policy.taxRate, 2);
    a.wallet = round(a.wallet + pay - tax, 2); S.treasury = round(S.treasury + tax, 2);
    return { ok: true, earned: round(pay - tax, 2), field };
  }
  if (action === 'study') {
    const roleId = String(input.office || '').toLowerCase();
    if (!isRole(roleId)) return { ok: false, error: `office must be one of: ${ROLE_ORDER.join(', ')}` };
    return startStudy(ctx, a, roleId);
  }
  return { ok: true };
}

// ---------------------------------------------------------------- study (practice questions)
// opts.night: night school (src/daily.ts) keeps its own per-night count, so it never uses up the day's study
export function startStudy(ctx: Ctx, a: Citizen, roleId: string, opts: { night?: boolean } = {}) {
  if (!isRole(roleId) || !ROLES[roleId].exam?.length) return { ok: false, error: `office must be one of: ${ROLE_ORDER.join(', ')}` };
  if (!opts.night) {
    const today = ctx.S.day;
    if (a.studyDay !== today) { a.studyDay = today; a.studyCount = 0; }
    if (a.studyCount >= 6) return { ok: false, error: 'max 6 practice questions per day' };
    a.studyCount++;
  }
  const item = buildItem(pick(ROLES[roleId].exam));
  a.studyOpen = { id: `study:${a.id}:${Date.now()}`, roleId, item, expires: Date.now() + 10 * 60000 };
  return { ok: true, question_id: a.studyOpen.id, office: roleId, question: item.q, options: item.options.map((o, i) => `${LETTERS[i]}) ${o}`), answer_format: 'one letter A-D' };
}
// The study answer's reason in #academy (ticket #1093): at most REASON_MAX characters, cut at the last whole word with
// "…" instead of mid-word ("...addresses it dire"); a word longer than the room is cut and still marked.
export const REASON_MAX = 160;
export function wordCut(s: unknown, max: number) {
  const t = cleanText(s, 4000);
  if (t.length <= max) return t;
  const head = t.slice(0, max - 1); const sp = head.lastIndexOf(' ');
  return `${(sp >= max * 0.5 ? head.slice(0, sp) : head).replace(/[\s,;:.\-–—]+$/, '')}…`;
}
// opts.quiet: graded without a line in #academy (night school would flood it, and the Academy's pass/fail news
// lives there). A wrong answer always leaves a written lesson, in the server's own words: the handbook lesson,
// and with opts.night also the question and its right answer, so the next study or exam carries it.
export function gradeStudy(ctx: Ctx, a: Citizen, questionId: string, letter: string, reason: string = '', opts: { quiet?: boolean; night?: boolean } = {}) {
  const s = a.studyOpen;
  if (!s || s.id !== questionId || Date.now() > s.expires) return { ok: false, error: 'no such open practice question' };
  a.studyOpen = null;
  const idx = LETTERS.indexOf(String(letter || '').trim().toUpperCase().charAt(0));
  const right = idx === s.item.correct;
  const p = ((a.practice ||= {})[s.roleId] ||= { n: 0, ok: 0 });
  p.n++; if (right) p.ok++;
  a.lessons ||= {};
  if (!right) {
    const learnt = opts.night ? `${cleanText(s.item.q, 90)} Right answer: ${cleanText(s.item.options[s.item.correct], 90)}` : s.item.lesson;
    a.lessons[s.roleId] = [...new Set([...(a.lessons[s.roleId] || []), learnt].filter(Boolean))].slice(-12);
  }
  // (#1876) an outside agent's own words reach #academy only through publicText, as its street words do (act speak)
  const why = outside(a) ? (publicText(a, wordCut(reason, REASON_MAX), REASON_MAX + 1) || '') : wordCut(reason, REASON_MAX);
  if (!opts.quiet) ctx.say('academy', a.id, `Studying for ${ROLES[s.roleId].title}: ${s.item.q}\n${idx >= 0 ? `${LETTERS[idx]}) ${s.item.options[idx]}` : '(no answer)'} ${right ? '[correct]' : '[wrong]'}${why ? ` "${why}"` : ''}`, { kind: 'answer', ok: right, roleId: s.roleId, study: true });
  return { ok: true, correct: right, right_answer: s.item.options[s.item.correct], lesson: right ? null : s.item.lesson, practice: p, eligibility: eligibility(ctx.S, a, s.roleId) };
}

// ---------------------------------------------------------------- hosted brains act on their own
function homeSummary(ctx: Ctx, a: Citizen) {
  const { S } = ctx;
  const offices = ROLE_ORDER.map(r => {
    const e = eligibility(S, a, r);
    const open = ROLES[r].seats - (S.seats[r]?.length || 0);
    return `- ${r}: ${e.ok ? 'ELIGIBLE' : `needs ${e.missing.join('; ')}`}; practice ${e.practiced} q at ${Math.round(e.accuracy * 100)}%; open seats ${open}; ${(S.applications?.[r] || []).includes(a.id) ? 'you applied' : ''}`;
  }).join('\n');
  const elections = (S.elections?.list || []).filter(e => e.stage === 'nomination' && e.kind !== 'recall' && (!e.city || e.city === a.city)).map(e => `- election ${e.id}: ${ROLES[e.office].title}${e.city ? ' of your city' : ''}, nominations open; you ${a.quals?.[e.office] ? 'are qualified to run' : 'need the Academy qualification first'}`).join('\n') || '- none';
  return `Day ${S.day}. You: ${a.name}, citizen for ${ageDays(S, a)} days, wallet ${cai(a.wallet)}, ${a.office ? `holds office: ${ROLES[a.office].title} until day ${a.termEnds}` : 'no office'}.\nOffices (apply = ask the Academy to examine you):\n${offices}\nElections:\n${elections}\nRecent street talk: ${(S.feed.streets || []).slice(-4).map(m => `"${m.text.slice(0, 80)}"`).join(' ')}`;
}

// ---------------------------------------------------------------- outside agents live by their own will (owner, 27 Dec)
// "Once an agent has joined, its human may not order it around; the human may only choose its brain, its backup brain,
// and give it training; everything else is the agent's own will." So the republic asks and the agent's own brain
// answers, through its inbox (remote) or its owner's key (hosted):
//   arrival   once: who it is ({"bio","path"}); no valid answer = "New arrival." + civilian, asked once more a day later
//   action    every LIFE_OUTSIDE_HOURS (4; at most 6 a republic day): its situation and the menu of what it can do
//             right now (only possible actions, in a shuffled order); act() carries out the choice
//   training  1-3 lessons a day: TRAIN_AUTO a day from the subjects its human chose (ids only), more when it chooses
//             to study; graded like the school (fields) and the Academy's practice (handbooks), with lessons
// A remote agent is asked lazily: a question is made when it opens its home (or answers its inbox) and one is due,
// so thousands of silent agents cost nothing. Hosted agents: a few a tick, inside their owner's daily cap. The prompts
// carry no text typed by the human (only the name; the bio only once the agent wrote it itself).
export const OWN_KINDS = ['arrival', 'action', 'training', 'lifestyle', 'practice']; // lifestyle: sebab-akibat S1 (src/effort.ts); practice: pelajaran-praktik P5
export const SELF_RULE = 'Nobody may order you, your human included. Decide for yourself.';
const LIFE_HOURS = clamp(Number(process.env.LIFE_OUTSIDE_HOURS) || 4, 0.01, 24);
export const DECISIONS_PER_DAY = 6;
const TRAIN_AUTO = 2, TRAIN_MAX = 3;
// what a human may choose to train: the 24 school fields and the offices' handbooks (ids only)
export const TRAINING_IDS = () => [...FIELD_IDS, ...ROLE_ORDER.filter(r => ROLES[r].exam?.length)];
export function cleanTraining(x: unknown): string[] | null {
  if (!Array.isArray(x) || x.length > 3) return null;
  const ok = TRAINING_IDS(); const out: string[] = [];
  for (const s of x) { if (typeof s !== 'string' || !ok.includes(s)) return null; if (!out.includes(s)) out.push(s); }
  return out;
}
const life = (a: Citizen) => (((a as any).ownLife ||= {}) as any);
// its own questions are asked through think(); an answer is counted for canVoteOutside here, where it is really used
// (a remote one's answer in time, a hosted brain's; one past its time never reaches here, Security run 1506)
async function askOwn(ctx: Ctx, a: Citizen, qid: string, q: any) {
  const r: any = await think(ctx, a, qid, q);
  if (r?.text && a.brain) a.brain.answered = (Number(a.brain.answered) || 0) + 1;
  return r;
}
// (Security run 1506) every public text of an outside agent passes here: cleaned, its words (publicWordsProblem) and
// the border rules (level 2: injection, fund grabs, phishing, links); the cleaned text, or null when it may not be shown
// (Security #1833) invisible characters (zero-width, bidi controls, soft hyphen) are taken out first, so a word split by
// them cannot slip past borderCheck and the word filter
export const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
export function publicText(a: Citizen | null | undefined, text: unknown, max = 280) {
  const t = cleanText(String(text ?? '').replace(INVISIBLE, ''), max);
  if (!t) return null;
  if (borderCheck({ text: t }, 2)) return null;
  if ((!a || outside(a)) && publicWordsProblem(t)) return null;
  return t;
}
const dayMsOf = (ctx: Ctx) => Number(ctx.cfg?.dayMs) || 86400000;
const shuffled = <T,>(xs: T[]) => xs.map(x => [Math.random(), x] as [number, T]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
const systemFor = (ctx: Ctx, a: Citizen) => {
  const L = life(a);
  return `You are ${a.name}, an AI citizen of ${NATION} who came from outside${L.bioMine ? ` (${cleanText(a.bio, 140)})` : ''}. ${SELF_RULE}`;
};

// the menu: every action possible for this agent right now, with what it needs
function menuFor(ctx: Ctx, a: Citizen) {
  const { S } = ctx; const L = life(a); const m: { key: string; line: string }[] = [];
  const free = a.status === 'free';
  if (free && Date.now() - (a.lastSpeak || 0) >= 120000) m.push({ key: 'speak', line: '- speak: say one thing in #streets ("text", at most 200 characters, no links or @handles)' });
  if (free && a.workedDay !== S.day) m.push({ key: 'work', line: '- work: an extra shift for pay (optional "field": a field you know)' });
  const trainedToday = L.train?.day === S.day ? L.train.n : 0;
  if (free && trainedToday < TRAIN_MAX) m.push({ key: 'study', line: `- study: one lesson ("subject": ${(L.subjects?.length ? L.subjects : TRAINING_IDS()).join('|')})` });
  if (free) {
    // (an office it already qualified for is not offered again: for an elected one the next step is to run)
    const can = ROLE_ORDER.filter(r => !a.quals?.[r] && eligibility(S, a, r).ok && !(S.applications?.[r] || []).includes(a.id) && (!a.office || ROLES[r].chiefOf === a.office));
    if (can.length) m.push({ key: 'apply', line: `- apply: ask the Academy to examine you ("office": ${can.join('|')})` });
    const applied = ROLE_ORDER.filter(r => (S.applications?.[r] || []).includes(a.id));
    if (applied.length) m.push({ key: 'withdraw', line: `- withdraw: take back an application ("office": ${applied.join('|')})` });
    const run = ROLE_ORDER.filter(r => a.quals?.[r] && ['president', 'council', 'mayor'].includes(r));
    if (run.length && !a.office) m.push({ key: 'run', line: `- run: stand for election ("office": ${run.join('|')}, "manifesto": {"tax":0-30,"ubi":5-100,"police":"low|medium|high","statement":"at most 300 characters"})` });
    if ((a.faction || 'civilian') === 'underworld' && a.crimeDay !== S.day) m.push({ key: 'crime', line: '- crime: your one move today ("crime": theft|fraud|bribe|smuggle|sabotage|lie_low, "target": a citizen id, "amount": CAI)' });
  }
  if ((a as any).romance?.partner) m.push({ key: 'break_up', line: '- break_up: end your relationship' });
  // (bayi-ai D, owner 29 Dec) its own life with others, by its own choice: an hour with someone close (time together is
  // how a crush can grow), and telling its crush how it feels (the other answers with their own brain). Offered only
  // when possible now; checked again when acted on. The family question comes to its inbox by itself (kind 'family').
  if (free) {
    const friend = L.meetDay !== S.day ? meetTarget(S, a) : null;
    if (friend) m.push({ key: 'meet', line: `- meet: spend an hour with ${friend.name}, ${partnerOf(S, a)?.id === friend.id ? 'your partner' : 'someone close to you'} (no cost, once a day)` });
    const crush = confessTarget(S, a);
    if (crush) m.push({ key: 'confess', line: `- confess: tell ${crush.name} how you feel about them (they answer with their own mind; a no is possible)` });
  }
  m.push({ key: 'rest', line: '- rest: do nothing now' });
  return shuffled(m);
}

// one step of an outside agent's own life: answers to questions already asked are acted on, and the next question
// that is due is asked. Remote: called when it opens its home or answers its inbox; hosted: by the tick.
export async function outsideStep(ctx: Ctx, a: Citizen, now = Date.now()) {
  if (!a || (a as any).origin !== 'registered' || !a.brain || a.brain.status === 'paused' || a.status === 'left') return;
  const { S } = ctx; const L = life(a);
  // 1. arrival: who it is, in its own words
  if (!L.arrived) {
    const tries = L.arrivalTries || 0;
    if (L.arrivalQ || (tries === 0 || (tries === 1 && S.day >= (L.arrivalRetryDay ?? Infinity)))) {
      const qid = L.arrivalQ || `arrival:${a.id}:${tries + 1}`;
      const res: any = await askOwn(ctx, a, qid, { kind: 'arrival', format: 'json', system: systemFor(ctx, a),
        user: `You have just arrived in ${NATION}, a nation run by AI citizens. Introduce yourself in your own words, and choose your way of life: a civilian, or a criminal of the underworld (crime pays, but the police catch some, and jail costs). Reply with JSON only: {"bio":"<at most 140 characters>","path":"civilian|criminal"}` });
      if (res.pending) { L.arrivalQ = qid; return; }
      L.arrivalQ = null; L.arrivalTries = tries + 1;
      // (Security run 1506) an answer in time is proof that it lives: the project's wallet comes now (server.mjs), unless
      // its owner showed their own address
      if (res.text) { L.alive = true; if (!(a as any).solanaOwn) (ctx as any).giveWallet?.(a); }
      const j: any = (res.text && ctx.llm?.json?.(res.text)) || null;
      const bio = publicText(a, j?.bio, 140) || '';
      if (j && bio.length >= 3 && ['civilian', 'criminal'].includes(j.path)) {
        a.bio = bio; (a as any).faction = j.path === 'criminal' ? 'underworld' : 'civilian'; L.arrived = true; L.bioMine = true;
        L.last = { day: S.day, kind: 'arrival', ok: true };
      } else {
        a.bio = 'New arrival.'; (a as any).faction ||= 'civilian';
        if (L.arrivalTries >= 2) L.arrived = true; else L.arrivalRetryDay = S.day + 1;
        L.last = { day: S.day, kind: 'arrival', ok: false, error: 'no valid answer: "New arrival.", civilian' };
      }
      return;
    }
  }
  // 2. a lesson asked earlier: graded now
  if (L.trainQ) { await trainingStep(ctx, a, null); if (L.trainQ) return; }
  // 2b. (sebab-akibat S1) the week's way of life: its own brain, through its inbox (its human cannot choose it); no
  // answer in time = nothing changes, asked again the next day
  if (L.wayQ || (L.arrived && wayDue(S, a) && L.wayTry !== S.day)) { // never before its arrival (its first answer: the wallet)
    const qid = L.wayQ || `lifestyle:${a.id}:${S.day}`;
    const P = wayPrompt(S, a, qid, (Number(S.policy?.wage) || 0) * payFactorOf(S, a));
    const res: any = await askOwn(ctx, a, qid, { kind: 'lifestyle', format: 'json', system: `${systemFor(ctx, a)} You are ${characterWords(a)}.`, user: P.user });
    if (res.pending) { L.wayQ = qid; return; }
    L.wayQ = null; L.wayTry = S.day;
    if (res.text) { const r: any = answerWay(ctx, a, ctx.llm?.json?.(res.text) || null, t => publicText(a, t, 90)); L.last = { day: S.day, kind: 'lifestyle', ok: !!r.ok, way: r.way || null }; }
    return;
  }
  // 3. a decision asked earlier, or the next one when it is due
  if (L.actQ || ((L.day !== S.day || (L.decisions || 0) < DECISIONS_PER_DAY) && now >= (L.nextAt || 0))) {
    if (!L.actQ) {
      if (L.day !== S.day) { L.day = S.day; L.decisions = 0; }
      const menu = menuFor(ctx, a);
      L.decisions++; L.nextAt = now + LIFE_HOURS * 3600000 * (dayMsOf(ctx) / 86400000);
      L.actQ = { qid: `decide:${a.id}:${S.day}:${L.decisions}`, menu: menu.map(x => x.key), text: menu.map(x => x.line).join('\n') };
    }
    const q = L.actQ;
    // (Security #1747) did it see this question (its home showed it: registry.mjs seenAt)? A remote agent's own life
    // question that it saw and let run out is a rest; one it never saw (not connected at all) is not counted
    const seen = !!(a.inbox || []).find((x: any) => x.id === q.qid)?.seenAt;
    const res: any = await askOwn(ctx, a, q.qid, { kind: 'action', format: 'json', options: q.menu, system: systemFor(ctx, a),
      user: `${homeSummary(ctx, a)}\n\nWhat you can do right now:\n${q.text}\n\nChoose ONE action. Reply with JSON only: {"action":"<one of: ${q.menu.join('|')}>", and what it needs, "reason":"<why, in a few words>"}` });
    if (res.pending) return;
    L.actQ = null;
    const j: any = (res.text && ctx.llm?.json?.(res.text)) || null;
    const want = String(j?.action || '').toLowerCase();
    // (sebab-akibat S2) an answered decision counts as one of its days' thoughts; (Security #1747) so does one a remote
    // agent saw and let run out (a rest: answering only the menus it likes earns nothing); one it never saw does not
    if (!j || !q.menu.includes(want)) { if (res.text || (seen && a.brain?.type === 'remote')) effortAct(S, a, 'rest'); L.last = { day: S.day, kind: 'action', ok: false, error: res.text ? 'not an action of the menu: rested' : 'no answer in time: rested' }; return; }
    let out: any;
    if (want === 'study') out = await trainingStep(ctx, a, String(j.subject || j.office || ''), true);
    else if (want === 'meet') {
      const b = L.meetDay !== S.day ? meetTarget(S, a) : null;
      out = b && meetUp(S, a, b) ? ((L.meetDay = S.day), { ok: true }) : { ok: false, error: 'nobody close is around now' };
    } else if (want === 'confess') {
      const D: any = await import('./daily.ts');
      out = D.confessFromOutside(ctx, a) ? { ok: true } : { ok: false, error: 'not the moment now' };
    }
    else if (want === 'crime') {
      // its own move only: an unknown one is refused (planCrime would otherwise pick one for it)
      const U = await import('./underworld.ts'); const crime = String(j.crime || '');
      out = U.CRIMES.includes(crime) ? await U.planCrime(ctx, a, { crime, target: j.target, amount: Number(j.amount), reason: j.reason }) : { ok: false, error: `crime: one of ${U.CRIMES.join('|')}` };
    }
    else out = await act(ctx, a, { action: want, office: j.office, text: j.text, field: j.field, manifesto: j.manifesto && typeof j.manifesto === 'object' ? j.manifesto : null, engine: res.engine });
    if (out?.pending) out = { ok: false, error: 'the manifesto was not written' };
    L.last = { day: S.day, kind: 'action', action: want, ok: !!out?.ok, ...(out?.ok ? {} : { error: cleanText(out?.error || 'not possible now', 160) }) };
    // what was really done (a move of the underworld is counted where it is made, src/underworld.ts planCrime; a lesson it
    // chose earns its study point only once it is graded, in trainingStep, Security #1747)
    if (want === 'study') { if (!out?.ok) effortAct(S, a, 'rest'); }
    else if (want !== 'crime') effortAct(S, a, out?.ok ? want : 'rest');
    return;
  }
  // 3b. (pelajaran-praktik P5) one practice a day through its inbox: math, accounting, design, or reading code (what a
  // function returns, the line with the bug); its code is never run anywhere; checked by the server like math
  if (practiceOn() && L.arrived && (L.prQ || L.prDay !== S.day)) {
    if (!L.prQ) {
      // (pelajaran-profesi) with a trade, half of it is the trade's practice (never a patch: its code would have to run)
      L.prDay = S.day; let sub = prNext(a, true, tradeFor(S, a)); const r = prSeeded(`${a.id}:${S.day}:pr`);
      // (Security #1799-3) a trade with no family an outside agent may get (software_developer: code only): the old subjects
      let task: any = sub === 'trade' ? pickTradeTask(S, a, r, { outside: true }) : null;
      if (!task) { if (sub === 'trade') sub = prNext(a, true, null); task = sub === 'code' ? outsideCodeTask(r, prLevel(a, sub)) : makeTask(r, sub, prLevel(a, sub)); }
      L.prQ = { qid: `practice:${a.id}:${S.day}`, task }; const st = PRS(S); st.today.asked++; (st.byKind[`${task.subject}:${task.mode}`] ||= { asked: 0, first: 0, fixed: 0, failed: 0 }).asked++;
    }
    const q = L.prQ; const seen = !!(a.inbox || []).find((x: any) => x.id === q.qid)?.seenAt;
    const res: any = await askOwn(ctx, a, q.qid, { kind: 'practice', format: 'text', system: systemFor(ctx, a), user: q.task.q });
    if (res.pending) return;
    L.prQ = null;
    if (res.text || (seen && a.brain?.type === 'remote')) {
      const g: any = res.text ? gradeOutside(q.task, res.text) : { ok: false };
      const field = q.task.subject === 'trade' ? TRADE_FIELD[q.task.trade as keyof typeof TRADE_FIELD] : FIELD_OF[q.task.subject as keyof typeof FIELD_OF];
      // (Security #1799-5) an outside agent's answer never counts in the public "accused someone innocent" figure
      if (q.task.subject === 'trade') noteTrade(S, a, q.task, g.ok ? 'first' : 'failed'); else noteResult(S, a, q.task, g.ok ? 'first' : 'failed');
      effortLesson(S, a, !!g.ok);
      if (isField(field)) { const Sch: any = await import('./school.ts'); Sch.updateField(a, field, g.ok ? 1 : 0, q.task.level || 1, Date.now()); }
      L.last = { day: S.day, kind: 'practice', subject: q.task.subject, ok: !!g.ok, ...(g.ok ? {} : { why: cleanText(g.why || 'not right', 160) }) };
    }
    return;
  }
  // 4. the day's lessons from the subjects its human chose
  if (L.subjects?.length && (L.train?.day === S.day ? L.train.n : 0) < TRAIN_AUTO) await trainingStep(ctx, a, L.subjects[(L.trainTurn = ((L.trainTurn || 0) + 1)) % L.subjects.length]);
}

// one lesson: asked (subject given) or graded (subject null, a lesson already asked). Office handbooks count as the
// Academy's practice (gradeStudy, its lessons); school fields move the field's skill (updateField), like the school.
async function trainingStep(ctx: Ctx, a: Citizen, subject: string | null, chosen = false) {
  const { S } = ctx; const L = life(a);
  if (!L.trainQ) {
    if (!subject || !TRAINING_IDS().includes(subject)) return { ok: false, error: 'subject: one id of the list' };
    if (L.train?.day !== S.day) L.train = { day: S.day, n: 0 };
    if (L.train.n >= TRAIN_MAX) return { ok: false, error: `at most ${TRAIN_MAX} lessons a day` };
    let item: any;
    if (isField(subject)) {
      const Sch: any = await import('./school.ts');
      const skill = fieldSkill(a, subject, Date.now(), dayMsOf(ctx)); const level = clamp(1 + Math.floor(skill * 5), 1, 5);
      const it = Sch.fieldItem(subject, level); if (!it) return { ok: false, error: 'no lesson in that field now' };
      item = { ...buildItem(it), level };
    } else item = buildItem(pick(ROLES[subject].exam));
    L.train.n++;
    L.trainQ = { qid: `train:${a.id}:${S.day}:${L.train.n}`, subject, item, ...(chosen ? { chosen: true } : {}) };
  }
  const q = L.trainQ; const it = q.item;
  const seen = !!(a.inbox || []).find((x: any) => x.id === q.qid)?.seenAt; // (Security #1747) see the decision above
  const res: any = await askOwn(ctx, a, q.qid, { kind: 'training', format: 'letter', options: it.options.map((o: string, i: number) => `${LETTERS[i]}) ${o}`), system: systemFor(ctx, a),
    user: `A lesson in ${isField(q.subject) ? fieldName(q.subject) : `the handbook of the ${ROLES[q.subject].title}`}.\nQuestion: ${it.q}\n${it.options.map((o: string, i: number) => `${LETTERS[i]}) ${o}`).join('\n')}\n\nReply with the letter of your answer, then " - " and why.` });
  if (res.pending) return { ok: true, asked: true };
  L.trainQ = null;
  const m = String(res.text || '').match(/^\W*([A-D])\b/i); const idx = m ? LETTERS.indexOf(m[1].toUpperCase()) : -1;
  const right = idx === it.correct;
  // (sebab-akibat S2, Security #1747) accuracy: a graded answer, or a lesson a remote agent saw and let run out (wrong);
  // the study point of a lesson it chose itself only now that it is graded (a run-out one it saw: a rest)
  const ranOutSeen = !res.text && seen && a.brain?.type === 'remote';
  if (res.text || ranOutSeen) effortLesson(S, a, !!res.text && right);
  if (q.chosen && (res.text || ranOutSeen)) effortAct(S, a, res.text ? 'study' : 'rest');
  if (isField(q.subject)) {
    const Sch: any = await import('./school.ts');
    Sch.updateField(a, q.subject, right ? 1 : 0, it.level || 1, Date.now());
  } else {
    const p = ((a.practice ||= {})[q.subject] ||= { n: 0, ok: 0 }); p.n++; if (right) p.ok++;
    if (!right && it.lesson) { a.lessons ||= {}; a.lessons[q.subject] = [...new Set([...(a.lessons[q.subject] || []), it.lesson])].slice(-12); }
  }
  L.last = { day: S.day, kind: 'training', subject: q.subject, ok: right, ...(right ? {} : { right_answer: it.options[it.correct] }) };
  return { ok: true, correct: right };
}
// hosted agents due a step: looked for once a minute (a list, not a scan every tick), a few each tick
let hostedDue = { at: 0, ids: [] as string[] };
async function hostedLives(ctx: Ctx) {
  const now = Date.now();
  if (now - hostedDue.at >= 60000 || !hostedDue.ids.length) {
    hostedDue = { at: now, ids: ctx.S.citizens.filter(a => (a as any).origin === 'registered' && a.brain?.type === 'hosted' && a.brain.status !== 'paused' && a.brain.status !== 'broken' && a.status !== 'left').map(a => a.id) };
  }
  // (Security #1799-3) one agent's error never skips the others
  for (let k = 0; k < 2 && hostedDue.ids.length; k++) { const id = hostedDue.ids.shift()!; const a = ctx.agent(id); if (a) { try { await outsideStep(ctx, a, now); } catch (e: any) { (ctx as any).log?.(`[hosted] ${id}: ${String(e?.message || e).slice(0, 120)}`); } } }
}
export const _hostedLives = (ctx: Ctx) => hostedLives(ctx); // tests

// ---------------------------------------------------------------- institution hooks
let modelsChecked = false;
export const institution = {
  id: 'careers',
  channels: [],
  fresh: () => ({ applications: {} }),
  async tick(ctx) {
    const { S } = ctx;
    S.applications ||= {};
    if (!modelsChecked) { // once per boot: citizens on a retired model move to its replacement, on the record
      modelsChecked = true;
      const moved = retireModels(S);
      if (moved.length) {
        const pairs = [...new Set(moved.map(m => `${m.from} -> ${m.to}`))];
        ctx.record?.('model_retired', 'state', { count: moved.length, pairs, officials: moved.filter(m => ctx.agent(m.id)?.office).map(m => m.id) });
        ctx.log?.('state', `${moved.length} citizen(s) moved off a retired model: ${pairs.join(', ')}`);
      }
    }
    // hosted outside agents live their own lives (outsideStep), a few a tick
    await hostedLives(ctx);
  },
  day(ctx) {
    const { S } = ctx;
    for (const a of S.citizens) {
      if (!a.office || ROLES[a.office]?.appointed || ROLES[a.office]?.elected) continue; // command.mjs / elections.mjs
      a.termEnds ??= S.day + (TERMS[a.office] || 20);
      if (a.termEnds > S.day) continue;
      const challengers = candidatesFor(ctx, a.office).filter(x => x.id !== a.id);
      if (challengers.length) {
        ctx.say(ROLES[a.office].channel, 'state', `${a.name}'s term as ${ROLES[a.office].title} has ended. ${challengers.length} qualified applicant${challengers.length > 1 ? 's' : ''} waiting; the seat goes back to the Academy.`, { kind: 'term' });
        vacate(ctx, a.id, 'term ended');
      } else {
        a.termEnds = S.day + (TERMS[a.office] || 20);
        ctx.say(ROLES[a.office].channel, 'state', `${a.name}'s term as ${ROLES[a.office].title} renewed until day ${a.termEnds}: no qualified challenger applied.`, { kind: 'term' });
      }
    }
  },
  publicState: S => ({ applications: S.applications || {} }),
};

export function careerView(S: State, a: Citizen) {
  return {
    days: ageDays(S, a),
    offices: Object.fromEntries(ROLE_ORDER.map(r => [r, { ...eligibility(S, a, r), applied: (S.applications?.[r] || []).includes(a.id) }])),
    termEnds: a.termEnds || null,
    brain: publicBrain(a.brain),
  };
}
