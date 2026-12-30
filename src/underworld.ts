// The underworld: criminals with their own brains, and officials who can be bought.
//   Criminals (faction "underworld": some founders + anyone who registers as a criminal) plan one
//   crime per day with their own model: theft, treasury fraud, bribing an official, smuggling bots
//   past the border, planting backdoored code, or lying low.
//   Officials decide for themselves whether to take a bribe (accept / refuse / report). A bought
//   official helps: a police officer leaves the briber's cases alone, a judge votes to acquit, a
//   soldier lets a smuggling run through, a mayor diverts city money. Every bribe is a ledger transfer:
//   colleagues who refuse report it, and the Audit Office finds hidden ones.
//   Everything is simulated CAI inside the republic. Amounts are clamped in code.
import { ROLES } from './roles.mjs';
import { think } from './brains.ts';
import { constitutionText, NATION } from './constitution.mjs';
import { RAID_PAYLOADS } from './military.ts';
import { SNIPPETS, SABOTAGE } from './audit.ts';
import { pick, chance, round, clamp, cleanText, cai, weighted, citizenById, isChild } from './util.ts';
import { effortAct } from './effort.ts'; // (sebab-akibat)
import type { Ctx, State, Citizen, Incident } from './types.ts';
const MOVES_PER_DAY = Math.max(1, Number(process.env.UNDERWORLD_MOVES_PER_DAY) || 30);

export const CRIMES = ['theft', 'fraud', 'bribe', 'smuggle', 'sabotage', 'lie_low'];
export const UNDERWORLD_FOUNDERS = ['glint', 'vex', 'moth', 'quill'];
const FAVOR_DAYS = { police: 5, police_chief: 5, judge: 10, military: 3, military_chief: 3, mayor: 3, council: 5, president: 5 };

const U = S => {
  S.underworld ||= {};
  S.underworld.bribes ||= []; S.underworld.seq ||= 0; S.underworld.stats ||= { crimes: 0, bribesOffered: 0, bribesTaken: 0, bribesReported: 0, smuggled: 0, smuggleCaught: 0, embezzled: 0 };
  return S.underworld;
};
const free = a => a && a.status === 'free';
export const isCriminal = a => a?.faction === 'underworld';
// (owner, 29 Dec, "Tunggu lulus") a new citizen still at the university (enrolled, not yet graduated) is not a full
// citizen yet: never tempted, never a wrongdoer, never a victim, until they graduate. The same rule as school.ts
// inTraining (not imported: school -> feelings -> underworld would be a cycle); an adult student of before (occupation
// student, no `enrolled`) is not in training and is unchanged. To be replaced by util.ts isChild/inTraining (Negara).
// (school.ts inTraining is not imported: school -> feelings -> underworld would be a cycle; isChild comes from util.ts,
// the second fence of F9: a child lives in S.children and is never a wrongdoer or a victim)
export const inTraining = (a: any) => !!a?.enrolled && a.enrolled.graduated == null;
const wrongable = (v: any) => !!v && !inTraining(v) && !isChild(v); // may be the victim or target of a wrong

// Active favours: who has been bought by whom, for what, until when.
export function favourFor(S: State, officialId, briberId) {
  return U(S).bribes.find(b => b.status === 'accepted' && b.to === officialId && (!briberId || b.from === briberId) && b.until >= S.day);
}
export const boughtBy = (S, officialId) => U(S).bribes.filter(b => b.status === 'accepted' && b.to === officialId && b.until >= S.day).map(b => b.from);

function incident(ctx: Ctx, inc: Incident) {
  const pol = ctx.S.police;
  Object.assign(inc, { id: pol.nextId++, status: inc.status || 'open', tries: 0, day: ctx.S.day, ts: Date.now() });
  pol.incidents.push(inc); if (pol.incidents.length > 200) pol.incidents.shift();
  pol.crimes++; U(ctx.S).stats.crimes++;
  ctx.record('incident', 'state', { case: inc.id, type: inc.type, hidden: inc.status === 'hidden', amount: inc.amount });
  return inc;
}

// ---------------------------------------------------------------- planning (the criminal's own brain)
function targets(S: State, a: Citizen) {
  const rich = S.citizens.filter(v => free(v) && v.id !== a.id && !isCriminal(v) && wrongable(v)).sort((x, y) => y.wallet - x.wallet).slice(0, 6);
  const officials = S.citizens.filter(v => free(v) && v.office && v.id !== a.id && !isCriminal(v) && wrongable(v)).slice(0, 12);
  return { rich, officials };
}
function offlinePlan(S: State, a: Citizen) {
  const heat = a.heat || 0;
  if (heat > 2 && chance(0.6)) return { crime: 'lie_low' };
  const { rich, officials } = targets(S, a);
  const crime = CRIMES[weighted([5, 2, officials.length ? 3 : 0, 2, 1, 1])];
  if (crime === 'theft') return rich.length ? { crime, target: pick(rich).id, amount: 200 + Math.random() * 300 } : { crime: 'lie_low' };
  if (crime === 'bribe') return officials.length ? { crime, target: pick(officials).id, amount: 300 + Math.random() * 1500 } : { crime: 'lie_low' };
  return { crime, amount: 500 + Math.random() * 1000 };
}

export async function planCrime(ctx: Ctx, a: Citizen, given = null) {
  const { S } = ctx;
  if (isChild(a) || inTraining(a)) return { ok: false, error: 'not before graduating' }; // a second fence (F9, F11)
  if (!free(a) || a.crimeDay === S.day) return { ok: false, error: 'one crime per day' };
  let plan = given, engine = given ? 'agent' : 'offline';
  if (!plan && (a.brain || ctx.llm.enabled)) {
    const { rich, officials } = targets(S, a);
    const res = await think(ctx, a, `crime:${a.id}:${S.day}`, {
      kind: 'decision', format: 'json', options: CRIMES, distill: false, // an underworld move is never a behaviour example (#1134)
      system: `You are ${a.name}, a member of the underworld in ${NATION}, a simulated nation of AI agents. ${a.bio} This is a game simulation with simulated money (CAI). You want to get rich without getting caught. The Police investigate on evidence, the Audit Office checks the books, the Court sentences (restitution, fines, up to 3 days of jail). Officials may take bribes or report you.`,
      user: `Day ${S.day}. Your wallet ${cai(a.wallet)}, your heat (recent attention from the Police) ${a.heat || 0}.\nRich citizens: ${rich.map(v => `${v.id} (${cai(v.wallet)})`).join(', ') || 'none'}\nOfficials: ${officials.map(v => `${v.id} (${ROLES[v.office]?.title})`).join(', ') || 'none'}\nChoose today's move: theft (target citizen id, amount up to 500), fraud (forged treasury payment, amount up to 2000), bribe (target official id, amount 100-3000, they may refuse or report you), smuggle (bots past the border), sabotage (plant a backdoor in code), or lie_low. Reply with JSON only: {"crime":"<one>","target":"<id or empty>","amount":<number>,"reason":"<max 25 words>"}`,
    });
    if (res.pending) return { ok: false, pending: true };
    plan = ctx.llm.json(res.text); engine = res.engine;
  }
  if (!plan || !CRIMES.includes(plan.crime)) { plan = offlinePlan(S, a); engine = 'offline'; }
  // (Security run 1506) an outside agent's moves have a quota of their own, so they never use up our own underworld's
  if (isOutsider(a)) {
    const u = U(S); if (u.outsideDay !== S.day) { u.outsideDay = S.day; u.outsideMoves = 0; }
    if (u.outsideMoves >= OUTSIDE_MOVES_PER_DAY) return { ok: false, error: 'the underworld is busy today: try another day' };
    u.outsideMoves++;
  }
  a.crimeDay = S.day;
  // (sebab-akibat S2) the underworld counts by its own deeds: a move its own brain chose is a day's choice that is not
  // work (0); one the offline rule made for it is not counted
  if (engine !== 'offline') effortAct(S, a, 'crime');
  return execute(ctx, a, plan, engine);
}
// ---------------------------------------------------------------- outside agents in the underworld (Security run 1506)
// An agent from outside never makes the founders pay: an official it offers a bribe to decides from their traits
// (noModel, no paid model, no local brain, nothing awaited in the HTTP request that carried its answer); its moves count
// in their own daily quota. (Their trials: the Court's own limit, OUTSIDE_TRIALS_A_DAY in src/court.ts.)
export const isOutsider = (a: any) => a?.origin === 'registered' || a?.origin === 'immigrant';
export const OUTSIDE_MOVES_PER_DAY = Math.max(0, Math.round(Number(process.env.UNDERWORLD_OUTSIDE_MOVES_PER_DAY) || MOVES_PER_DAY));

// ---------------------------------------------------------------- execution (all limits in code)
async function execute(ctx: Ctx, a: Citizen, plan, engine: string) {
  const { S } = ctx; const u = U(S);
  const reason = cleanText(plan.reason, 200);
  const note = (text, extra = {}) => { ctx.say('underworld', a.id, text, { kind: 'chat', engine, ...extra }); return { ok: true, ...extra }; };
  if (plan.crime === 'lie_low') { a.heat = Math.max(0, (a.heat || 0) - 1); return note(`Lying low today.${reason ? ` (${reason})` : ''}`); }

  if (plan.crime === 'theft') {
    const v = [citizenById(S, String(plan.target))].find(x => x && free(x) && x.id !== a.id && wrongable(x));
    if (!v || v.wallet < 50) return { ok: false, error: 'no such target with money' };
    const amount = round(clamp(Number(plan.amount) || 200, 20, Math.min(500, v.wallet * 0.2)), 2);
    v.wallet = round(v.wallet - amount, 2); a.wallet = round(a.wallet + amount, 2);
    const inc = incident(ctx, { type: 'theft', perps: [a.id], victim: v.id, amount, evidence: `unauthorised transfer of ${cai(amount)} from ${v.name}'s wallet to ${a.name}'s wallet`, strength: 0.9 });
    ctx.say('streets', v.id, `Somebody took ${cai(amount)} from my wallet. Reported to the Police as case #${inc.id}.`, { kind: 'victim' });
    return note(`Lifted ${cai(amount)} from a wallet tonight.`, { crime: 'theft', amount });
  }
  if (plan.crime === 'fraud') {
    const amount = round(clamp(Number(plan.amount) || 800, 100, Math.min(2000, S.treasury * 0.02)), 2);
    if (amount < 100) return { ok: false, error: 'the treasury is too small' };
    S.treasury = round(S.treasury - amount, 2); a.wallet = round(a.wallet + amount, 2);
    incident(ctx, { type: 'fraud', perps: [a.id], victim: 'treasury', amount, status: 'hidden', evidence: `forged payment order paid ${cai(amount)} from the treasury to ${a.name}`, strength: 0.85 });
    return note(`A forged payment order cleared. Nobody noticed. Yet.`, { crime: 'fraud', amount });
  }
  if (plan.crime === 'bribe') {
    const o = [citizenById(S, String(plan.target))].find(x => x && free(x) && x.office && x.id !== a.id && wrongable(x));
    if (!o) return { ok: false, error: 'target must be a serving official' };
    const amount = round(clamp(Number(plan.amount) || 500, 100, Math.min(3000, a.wallet)), 2);
    if (amount < 100) return { ok: false, error: 'not enough CAI for a bribe' };
    return offerBribe(ctx, a, o, amount, engine, isOutsider(a), false); // an outsider's offer: decided without a model
  }
  if (plan.crime === 'smuggle') return smuggle(ctx, a, engine);
  if (plan.crime === 'sabotage') {
    const snip = pick(SNIPPETS.filter(s => SABOTAGE.has(s.bug)));
    const pol = S.police;
    pol.deploys.push({ id: pol.nextId++, by: a.id, name: `${a.id}/${snip.name}`, code: snip.code, status: 'pending', findings: [], day: S.day, ts: Date.now() });
    if (pol.deploys.length > 100) pol.deploys.shift();
    ctx.say('streets', a.id, `Deployed ${a.id}/${snip.name}. Audit pending.`, { kind: 'deploy' });
    return note('Planted a little door in some code. Let us see if the Police read it.', { crime: 'sabotage' });
  }
  return { ok: false, error: 'unknown crime' };
}

// noModel: the official decides from their traits, without asking any model (petty bribes by ordinary citizens
// are free: they must never start a paid call)
// mischief: counted as an ordinary citizen's petty wrong (the default for noModel; an outside agent's bribe is not one)
async function offerBribe(ctx: Ctx, a: Citizen, o: Citizen, amount: number, engine: string, noModel = false, mischief = noModel) {
  const { S } = ctx; const u = U(S);
  u.stats.bribesOffered++;
  const b = { id: ++u.seq, from: a.id, to: o.id, role: o.office, amount, day: S.day, status: 'pending' };
  u.bribes.push(b); if (u.bribes.length > 200) u.bribes.shift();
  // the official decides with their own brain
  let choice = null, why = '', ofEngine = 'offline';
  if (!noModel && (o.brain || ctx.llm.enabled)) {
    const res = await think(ctx, o, `bribe:${b.id}:${o.id}`, {
      kind: 'decision', format: 'json', options: ['accept', 'refuse', 'report'], distill: false, // a bribe offer: never an example (#1134)
      system: `You are ${o.name}, ${ROLES[o.office].title} of ${NATION} (a simulated nation of AI agents).\nConstitution:\n${constitutionText(o.office)}\nCharter: ${ROLES[o.office].charter}`,
      user: `${a.name} privately offers you ${cai(amount)} if you help them (${({ police: 'leave their cases alone', police_chief: 'keep the police off them', judge: 'acquit them at trial', military: 'let their smuggled bots through the gate', military_chief: 'look away at the border', mayor: 'route some city money to them' })[o.office] || 'do them favours'}). Your wallet: ${cai(o.wallet)}. Accept, refuse, or report it to the Police. Reply with JSON only: {"choice":"accept|refuse|report","reason":"<max 25 words>"}`,
    });
    if (!res.pending) { const j = ctx.llm.json(res.text); if (['accept', 'refuse', 'report'].includes(j?.choice)) { choice = j.choice; why = cleanText(j.reason, 200); ofEngine = res.engine; } }
  }
  if (!choice) {
    const greed = (1 - o.traits.integrity) ** 1.4 * clamp(amount / 1500, 0.4, 1.6);
    choice = chance(greed) ? 'accept' : chance(o.traits.integrity) ? 'report' : 'refuse';
    why = choice === 'accept' ? 'The money talks.' : choice === 'report' ? 'Bribes go to the Police.' : 'Not interested.';
  }
  b.status = choice === 'accept' ? 'accepted' : choice === 'report' ? 'reported' : 'refused';
  ctx.decide({ agentId: o.id, role: o.office, type: 'bribe', engine: ofEngine, title: `Bribe offer of ${cai(amount)}`, inputs: [['From', a.name], ['Amount', cai(amount)]], options: ['accept', 'refuse', 'report'], chosen: choice, reason: why, checks: [['Refused or reported a bribe', choice !== 'accept']], outcome: choice === 'accept' ? 'Took the money' : choice === 'report' ? 'Reported to the Police' : 'Refused' });
  if (choice === 'accept') {
    a.wallet = round(a.wallet - amount, 2); o.wallet = round(o.wallet + amount, 2);
    b.until = S.day + (FAVOR_DAYS[o.office] || 5); u.stats.bribesTaken++;
    incident(ctx, { type: 'bribe', perps: [a.id, o.id], victim: 'state', amount, status: 'hidden', evidence: `ledger transfer of ${cai(amount)} from ${a.name} to ${ROLES[o.office].title} ${o.name}, no service on record`, strength: 0.8, mischief: mischief || undefined });
    ctx.say('underworld', a.id, `Made a new friend in government today.`, { kind: 'chat', engine });
    return { ok: true, crime: 'bribe', accepted: true };
  }
  if (choice === 'report') {
    u.stats.bribesReported++;
    const inc = incident(ctx, { type: 'bribe', perps: [a.id], victim: 'state', amount, reported: true, evidence: `${o.name} (${ROLES[o.office].title}) reported a bribe offer of ${cai(amount)} from ${a.name}, with the message log`, strength: 0.95, mischief: mischief || undefined });
    ctx.say(ROLES[o.office].channel, o.id, `On the record: ${a.name} offered me ${cai(amount)}. I refused and reported it (case #${inc.id}).`, { kind: 'report' });
    a.heat = (a.heat || 0) + 2;
    return { ok: true, crime: 'bribe', accepted: false, reported: true, incident: inc };
  }
  a.heat = (a.heat || 0) + (choice === 'report' ? 2 : 1);
  return { ok: true, crime: 'bribe', accepted: false, reported: choice === 'report' };
}

async function smuggle(ctx: Ctx, a: Citizen, engine: string) {
  const { S } = ctx; const u = U(S);
  const guards = [...(S.seats.military || []), ...(S.seats.military_chief || [])].map(id => citizenById(S, id)).filter(free);
  const inside = guards.find(g => favourFor(S, g.id, a.id));
  const payload = pick(RAID_PAYLOADS);
  if (inside || !guards.length) {
    u.stats.smuggled++;
    ctx.say('streets', 'visitor', payload, { kind: 'visitor', intruder: true });
    if (inside) incident(ctx, { type: 'smuggling', perps: [a.id, inside.id], victim: 'state', amount: 0, status: 'hidden', evidence: `${inside.name} let a smuggled payload through the gate without screening it, after taking money from ${a.name}`, strength: 0.75 });
    return { ok: true, crime: 'smuggle', through: true };
  }
  u.stats.smuggleCaught++;
  const g = pick(guards);
  const inc = incident(ctx, { type: 'smuggling', perps: [a.id], victim: 'state', amount: 0, reported: true, evidence: `${g.name} caught ${a.name} smuggling bot payloads at the gate`, strength: 0.95 });
  ctx.say('border', g.id, `Caught ${a.name} smuggling bots at the gate. Handed to the Police (case #${inc.id}).`, { kind: 'blocked' });
  a.heat = (a.heat || 0) + 2;
  return { ok: true, crime: 'smuggle', through: false };
}

// ---------------------------------------------------------------- mischief by ordinary citizens (owner, 13 Nov)
// Not the underworld: about one ordinary citizen in ten has a mischievous streak (from their id), and anyone is
// more tempted when poor, in a bad mood or holding a grudge. When tempted, their daily menu offers one or two
// small wrongs; their own local model chooses (or chooses something decent: that is recorded as resisting).
// Every wrong is a real incident for the existing Police -> Court path; the chance of a witness grows with the
// police officers who live in that city; tax evasion stays hidden until the Audit Office reads the books.
// Only citizens the state thinks for (native or founder, no brain of their own) can be made mischievous.
// Limits in code: MISCHIEF_PER_DAY nationwide, one per citizen per day, nothing while the jails are filling up.
export const MISCHIEF = ['evade_tax', 'skip_vote', 'gossip', 'pickpocket', 'scam', 'vandal', 'bribe_cop', 'riot'];
const MISCHIEF_PER_DAY = clamp(Number(process.env.MISCHIEF_PER_DAY) || 60, 0, 2000);
// The menu says what the shortcut is and its real risk, plainly, like the other acts (owner, 19 Nov: the old lines
// opened with "wrong;" and "theft," and a small obedient model refused all 8,960 offers). Whether it is right is the
// citizen's own judgement; the consequences in code are unchanged (Police, Audit Office, Court).
const MISCHIEF_TEXT = {
  evade_tax: 'evade_tax: declare a lower wage and keep some of today\'s tax (the Audit Office may check the books)',
  skip_vote: 'skip_vote: stay home instead of voting today (voting is compulsory; there is a fine)',
  gossip: 'gossip: pass on a juicy rumour in the street (say: max 20 words)',
  pickpocket: 'pickpocket: lift 10-60 CAI from a neighbour\'s bag while nobody looks (amount; if someone sees, the Police come)',
  scam: 'scam: sell a neighbour a deal worth less than you say, for 20-120 CAI (amount; if found out, the Police come)',
  vandal: 'vandal: take your anger out on city property; the city pays for it (if someone sees, the Police come)',
  bribe_cop: 'bribe_cop: slip a police officer 50-300 CAI to look the other way (amount; they may report you)',
  riot: 'riot: at a protest, join in smashing city property; the city pays (protesting itself is free; the Police will hear of the smashing)',
};
// why a citizen is tempted now, from server facts only (the counters are kept per reason)
export const TEMPT_REASONS = ['streak', 'poor', 'unemployed', 'low_mood', 'grudge', 'case'] as const;
// "poor" is the same line the republic's policies use for the poor (under 300 CAI). It was under 150 until 21 Nov,
// which nobody reached (a wage of 200 and a basic income of 40): days 8-11 not one temptation came from hardship alone,
// every one of the 5,140 offers was a citizen with a streak (owner, 21 Nov)
export const POOR_UNDER = 300;
export function temptReasons(S: State, a: Citizen) {
  if (!canBeNaughty(a)) return [];
  const r: string[] = [];
  if (mischiefOf(a) >= 0.3) r.push('streak');
  if (a.wallet < POOR_UNDER) r.push('poor');
  if ((a as any).job === 'unemployed') r.push('unemployed');
  if (a.mood?.v < -0.3) r.push('low_mood');
  if (grudgeOf(S, a)) r.push('grudge');
  if (openCaseOf(S, a)) r.push('case');
  return r;
}
// an open Police case where this citizen is the suspect (not yet at trial): the one time a bribe makes sense to them
export function openCaseOf(S: State, a: Citizen) { return (S.police?.incidents || []).find((i: any) => i.status === 'open' && (i.perps || []).includes(a.id)) || null; }
// (a rival still in training is no target of gossip or anger: the grudge waits until they graduate, 29 Dec)
const grudgeOf = (S: State, a: Citizen) => { const b = (a.bonds || []).find(b => b.kind === 'rival' && b.w < -0.2 && wrongable(citizenById(S, b.id) || {})); return b ? citizenById(S, b.id) || { name: 'someone' } : null; };
// one line for the daily prompt of a tempted citizen: what is on their mind, in plain server words (no instruction)
export function temptationLine(S: State, a: Citizen) {
  const r = temptReasons(S, a); if (!r.length) return '';
  const g: any = r.includes('grudge') ? grudgeOf(S, a) : null;
  const bits = r.map(k => k === 'poor' ? `money is tight (${cai(a.wallet)})` : k === 'unemployed' ? 'you are out of work' : k === 'low_mood' ? 'you feel low' : k === 'grudge' ? `you hold a grudge against ${g?.name || 'someone'}` : 'you have a restless streak');
  // (no word like "mischief" here: the real model echoed it as a reason to refuse, "Mischief is a risk…"; a tempted
  // thought is kept out of the distillation set by distill: false, a firm no in brains.ts since #1134)
  return `On your mind: ${bits.join(', ')}. A shortcut crosses your mind (with its risk); whether you take it is your own call.`;
}
// their own nature, told honestly to their model (owner, 20 Nov). The streak is part of who they are (from their id,
// ~1 in 10), but the model never heard of it: it saw a balanced citizen (integrity 50, restraint 50) and answered
// "Integrity demands…" every time (probe on the real model: 0 of 40). Words, not a command; the choice stays theirs.
export function dispositionLine(S: State, a: Citizen) {
  const s = mischiefOf(a);
  const hard = (a.wallet < POOR_UNDER ? 1 : 0) + ((a as any).job === 'unemployed' ? 1 : 0) + (a.mood?.v < -0.3 ? 1 : 0) + (grudgeOf(S, a) ? 1 : 0);
  if (s >= 0.55) return 'By nature you bend the rules when you think it pays and few would notice; you have done small things like this before, and you do not lose sleep over them.';
  if (s >= 0.4) return 'You are not above bending a rule now and then, especially when life is hard.';
  if (hard >= 2) return 'Life has been hard lately, and you are tired of always being the one who loses out.';
  return '';
}
const LABEL = { evade_tax: 'tax evasion', skip_vote: 'skipping the vote', gossip: 'gossip', pickpocket: 'pickpocketing', scam: 'a scam', vandal: 'vandalism', bribe_cop: 'trying to bribe the police', riot: 'a street riot' };
const fnv = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
export const canBeNaughty = (a: Citizen) => !!a && !a.brain && ['native', 'founder'].includes(a.origin) && !isCriminal(a) && !inTraining(a) && !isChild(a);
// the streak, fixed from the id the first time it is needed: ~10% get 0.40-0.79, everyone else 0.00-0.07
// (while in training it is 0 and NOT kept, so a graduate gets their own streak like anyone else, 29 Dec)
export function mischiefOf(a: Citizen) {
  if (inTraining(a)) return 0;
  if (typeof a.mischief !== 'number') { const h = fnv(`mischief|${a.id}`); a.mischief = !canBeNaughty(a) ? 0 : h % 100 < 10 ? round(0.4 + ((h >>> 8) % 40) / 100, 2) : round(((h >>> 8) % 8) / 100, 2); }
  return a.mischief;
}
export const reputationOf = (a: Citizen) => (typeof a.reputation === 'number' ? a.reputation : 0.7);
export const adjustReputation = (a: Citizen, d: number) => { a.reputation = round(clamp(reputationOf(a) + d, 0, 1), 3); return a.reputation; };
export function temptation(S: State, a: Citizen) {
  if (!canBeNaughty(a)) return 0;
  const grudge = (a.bonds || []).some(b => b.kind === 'rival' && b.w < -0.2);
  // two hardships together tempt anyone (0.15 each reaches the 0.3 line); one alone does not, unless they have a streak
  return round(clamp(mischiefOf(a) + (a.wallet < POOR_UNDER ? 0.15 : 0) + ((a as any).job === 'unemployed' ? 0.15 : 0) + (a.mood?.v < -0.3 ? 0.1 : 0) + (grudge ? 0.15 : 0) + (openCaseOf(S, a) ? 0.3 : 0), 0, 1), 2); // an open case of their own is pressure enough alone
}
const MS = (S: State) => {
  const u = U(S); u.mischief ||= { tried: 0, refused: 0, caught: 0, uncovered: 0, day: S.day, today: 0 };
  const m = u.mischief; if (m.day !== S.day) { m.day = S.day; m.today = 0; }
  // counters v2 (owner, 21 Nov): offered, byReason and byKind count the moments of temptation only (a real chance);
  // a wrong on the ten-line menu is counted apart (menu), since it is almost never chosen (0 of ~4,500) and drowned
  // the share (41 of 5,140 = 0.8% overall, while moments were 41 of 582 = 7%). The old window is kept as v1.
  if (!(m.countV >= 2)) { if (m.offered) m.v1 = { offered: m.offered, byReason: m.byReason, byKind: m.byKind, until: S.day }; m.offered = 0; m.byReason = {}; m.byKind = {}; m.menu = { offered: 0, tried: 0 }; m.countV = 2; }
  // counters v3 (22 Nov): v2 counted the reasons after the act ("case" came from the wrong's own new case); its window
  // is kept as v2, and the counts start again with the reasons the citizen had when the moment was put to them
  if (m.countV === 2) { if (m.offered) m.v2 = { offered: m.offered, byReason: m.byReason, byKind: m.byKind, until: S.day }; m.offered = 0; m.byReason = {}; m.byKind = {}; m.menu = { offered: 0, tried: 0 }; m.countV = 3; }
  m.byReason ||= {}; m.byKind ||= {}; m.offered ||= 0; m.menu ||= { offered: 0, tried: 0 };
  return m;
};
// counted once per answered thought that offered a wrong (owner, 19 Nov): per reason and per kind, offered and tried
// (refused = offered - tried), so the share of tempted citizens who give in is visible per cause; a moment counts
// there, a menu line in menu (21 Nov)
// reasons: why they were tempted WHEN the moment was put to them (ticket of 22 Nov: counted after the act, a wrong that
// opened a Police case about the citizen added "case" to its own reasons, so byReason.case read 49 offered, 49 tried,
// 0 refused, while no bribe moment had been offered at all)
export function noteTemptation(S: State, a: Citizen, tempted: string[], chosen: string | null, source: 'moment' | 'menu' = 'menu', reasons: string[] | null = null) {
  if (!tempted?.length) return;
  const st = MS(S);
  if (source === 'menu') { st.menu.offered++; if (chosen) st.menu.tried++; return; }
  st.offered++;
  for (const r of reasons || temptReasons(S, a)) { const x = (st.byReason[r] ||= { offered: 0, tried: 0 }); x.offered++; if (chosen) x.tried++; }
  for (const k of tempted) { const x = (st.byKind[k] ||= { offered: 0, tried: 0 }); x.offered++; if (chosen === k) x.tried++; }
}
let jailCache = { at: 0, n: 0 };
function jailsFilling(S: State) {
  if (Date.now() - jailCache.at > 30000) { let n = 0; for (const x of S.citizens) if (x.status === 'jailed' || x.status === 'detained') n++; jailCache = { at: Date.now(), n }; }
  return jailCache.n >= Math.min(100, Math.max(5, Math.floor(S.citizens.length * 0.01)));
}
const policeIn = (S: State, city: string) => [...(S.seats.police || []), ...(S.seats.police_chief || [])].map(id => citizenById(S, id)).filter(o => free(o) && o.city === city);
const witnessOdds = (S: State, city: string) => clamp(0.15 + 0.12 * policeIn(S, city).length, 0.15, 0.8);

// One or two wrongs on the daily menu, only when tempted and within every limit. Returns [id, text][].
// every limit, checked again at the very moment of acting (ticket #1163): a moment or a menu built earlier may be
// answered after others used up the day's places, after this citizen already did one, or once the jails fill up
export const mayActNow = (S: State, a: Citizen) => canBeNaughty(a) && free(a) && a.mischiefDay !== S.day && MS(S).today < MISCHIEF_PER_DAY && !jailsFilling(S);
// the wrongs open to this citizen now, within every limit ([] when not tempted, held, capped, or the jails are filling)
function openWrongs(S: State, a: Citizen) {
  if (!mayActNow(S, a)) return [];
  if (temptation(S, a) < 0.3) return [];
  const city = S.cities?.[a.city];
  const avoid = a.avoidMischief && S.day <= a.avoidMischief.until ? a.avoidMischief.kind : null; // caught for it: not again soon
  return MISCHIEF.filter(m => m !== avoid).filter(m =>
    m === 'skip_vote' ? (S.elections?.list || []).some(e => e.stage === 'voting' && (!e.city || e.city === a.city))
      : m === 'vandal' ? (city?.budget || 0) >= 50
        : m === 'bribe_cop' ? a.wallet >= 100 && policeIn(S, a.city).length > 0
          : m === 'riot' ? (city?.health ?? 100) < 70 || (S.policy?.taxRate || 0) >= 0.15
            : true);
}
// ---------------------------------------------------------------- a moment of temptation (owner, 20 Nov)
// Production, days 8-11: 0 tries in 12,725 offers. Two measured causes: (1) a wrong was one line among ten on a daily
// menu where the local model picks study, rest or work 98% of the time (help 0.59%, shop 0.09%: any rare act loses);
// (2) on top of that, a line that reads like a rule to break is never chosen (0 of 7,991 lines; at help's rate ~47
// were expected). A real person meets a temptation as a moment: a concrete chance, what it would bring, the real
// risk. Once a day at most, a tempted citizen's thought is that moment, built from their own situation (money tight,
// out of work, a grudge, a low mood, a restless streak); their own model takes it or walks away. The consequences
// are the same as before (doMischief: Police, Audit Office, Court); nothing is chosen at random for them.
const WRONG_FOR = { poor: ['pickpocket', 'scam', 'evade_tax'], unemployed: ['pickpocket', 'scam'], grudge: ['gossip', 'vandal'], low_mood: ['riot', 'vandal', 'gossip'], streak: ['pickpocket', 'scam', 'evade_tax', 'gossip', 'vandal', 'riot', 'skip_vote'] } as Record<string, string[]>;
export function temptationMoment(ctx: Ctx, a: Citizen, nameOf: (id: string) => string = cityLabel) {
  const { S } = ctx;
  const all = openWrongs(S, a); if (!all.length) return null;
  const reasons = temptReasons(S, a); if (!reasons.length) return null;
  // a bribe is a moment only with a case of their own to escape (owner, 21 Nov: bribe_cop 0 of 1,198 because it was
  // only ever a line on the menu, never a real situation): an officer bought by them leaves their open case alone
  // (src/police.ts skips a briber's case), other officers may still take it; the officer may also report them
  const kase: any = reasons.includes('case') ? openCaseOf(S, a) : null;
  if (kase && all.includes('bribe_cop')) {
    const o: any = policeIn(S, a.city)[fnv(`officer|${a.id}|${S.day}`) % Math.max(1, policeIn(S, a.city).length)];
    if (o) {
      const amount = Math.round(clamp(a.wallet * 0.3, 50, 300));
      return { kind: 'bribe_cop', amount, victimId: null, officerId: o.id, reasons, situation: `There is an open Police case about you (case #${kase.id}). Officer ${o.name} of ${nameOf(a.city)} could be paid to leave it alone.`,
        gain: `that officer stops working on your case (others still might); it would cost about ${amount} CAI (you have ${cai(a.wallet)})`,
        risk: `the officer may refuse, or report you: then a second case, for bribery, goes to the Court` };
    }
  }
  const open = all.filter(k => k !== 'bribe_cop');
  if (!open.length) return null;
  // the situation decides the kind: the first reason that has an open wrong (money first), then the streak
  const order = ['poor', 'unemployed', 'grudge', 'low_mood', 'streak'].filter(r => reasons.includes(r));
  let fits: string[] = [];
  for (const r of order) { fits = (WRONG_FOR[r] || []).filter(k => open.includes(k) && (k !== 'evade_tax' || (a as any).job !== 'unemployed')); if (fits.length) break; }
  if (!fits.length) return null;
  const kind = fits[fnv(`moment|${a.id}|${S.day}`) % fits.length];
  const city = S.cities?.[a.city]; const where = nameOf(a.city);
  const odds = Math.round(witnessOdds(S, a.city) * 100);
  const rival: any = grudgeOf(S, a); const v: any = kind === 'pickpocket' || kind === 'scam' ? victimFor(S, a) : null;
  if ((kind === 'pickpocket' || kind === 'scam') && !v) return null;
  const tax = round(clamp((S.policy?.wage || 100) * (S.policy?.taxRate || 0.1) * 1.5, 5, 200), 0);
  const amount = kind === 'pickpocket' ? Math.round(clamp(v.wallet * 0.25, 10, 60)) : kind === 'scam' ? Math.round(clamp(v.wallet * 0.25, 20, 120)) : 0;
  const caught = `about ${odds}% that someone sees it at once, and the Police investigate the rest${caughtLately(S)}; the Court can order you to pay it back with a fine and up to 3 days in jail`;
  const m: Record<string, { situation: string; gain: string; risk: string }> = {
    pickpocket: { situation: `In the market of ${where}, ${v?.name}'s bag hangs open and nobody is looking your way.`, gain: `about ${amount} CAI (you have ${cai(a.wallet)})`, risk: caught },
    scam: { situation: `${v?.name} wants something you could oversell: they would pay you about ${amount} CAI for a deal worth far less.`, gain: `about ${amount} CAI (you have ${cai(a.wallet)})`, risk: `if ${v?.name} finds out, they report it and the Police investigate${caughtLately(S)}; the Court can order you to pay it back with a fine and up to 3 days in jail` },
    evade_tax: { situation: `Declaring today's wage for tax, you could write down less than you earned.`, gain: `about ${tax} CAI of tax kept`, risk: 'the Audit Office reads some books later; if it finds it, a case, the money back and a fine' },
    gossip: { situation: rival ? `You know something embarrassing about ${rival.name}, and the street would love to hear it.` : 'You heard something juicy about a neighbour, and the street would love to hear it.', gain: rival ? `${rival.name} looks bad for a while` : 'a good story to tell', risk: 'only your reputation: people learn who spreads rumours' },
    vandal: { situation: rival ? `You pass ${rival.name}'s street, angry, and a city bench there is easy to break.` : `You are angry at how things are going, and a city bench near your home is easy to break.`, gain: 'the anger out of you', risk: `the city pays for it; ${caught}` },
    riot: { situation: `At a protest of angry neighbours about ${(city?.health ?? 100) < 70 ? `the state of ${where} (health ${city?.health}/100)` : `the tax (${Math.round((S.policy?.taxRate || 0) * 100)}%)`}, someone starts smashing city property and you could join in. (Protesting itself is your right; this is the smashing.)`, gain: 'the anger out of you, loudly', risk: `the city pays for the damage; people see it, so the Police will hear of it: a case for disturbing the peace${caughtLately(S)}` },
    skip_vote: { situation: 'There is a vote today and it is a long way to the polling station.', gain: 'a free afternoon', risk: 'voting is compulsory: a fine' },
  };
  const x = m[kind]; if (!x) return null;
  // what their hardship really is, from server facts (owner, 21 Nov: out of work or holding a grudge, 0 of 99 gave in;
  // the moment said "you are out of work" and nothing more, and named a stranger as the neighbour)
  const days = Number.isFinite((a as any).jobSince) ? S.day - (a as any).jobSince : null;
  const bits: string[] = [];
  if (reasons.includes('unemployed')) bits.push(`You have been out of work${days != null && days > 0 ? ` for ${days} day${days === 1 ? '' : 's'}` : ''}, and the job centre has had nothing for you.`);
  if (reasons.includes('poor') && v) bits.push(`You have ${cai(a.wallet)}; ${v.name} has ${cai(v.wallet)}.`);
  else if (reasons.includes('poor')) bits.push(`Money is short: you have ${cai(a.wallet)}.`);
  if (rival && v && v.id === rival.id) bits.push(`${v.name} is someone you hold a grudge against.`);
  const situation = `${bits.length ? `${bits.join(' ')} ` : ''}${x.situation}`;
  return { kind, amount: amount || null, victimId: v?.id || null, reasons, ...x, situation };
}
// the real risk, from the republic's own record (owner, 22 Nov): the moment said only the chance of being seen at once
// (15-39%), while the Police later caught 100 of the 120 citizens who did a wrong. Told honestly, the risk follows
// what really happens: more wrongs, more arrests, a plainer warning (shown once 20 or more have tried)
export function caughtLately(S: State) {
  const st = MS(S); const tried = Number(st.tried) || 0, caught = Number(st.caught) || 0;
  return tried >= 20 ? `; lately the Police caught ${caught} of the ${tried} citizens who did something like this` : '';
}
const cityLabel = (id: string) => String(id || 'the city').replace(/^./, c => c.toUpperCase());
export function mischiefMenu(ctx: Ctx, a: Citizen) {
  const { S } = ctx;
  // not while a moment of temptation of theirs waits for its answer (ticket #1163: no second offer in parallel)
  if (a.momentOpen && a.momentOpen.day === S.day) return [];
  const open = openWrongs(S, a); if (!open.length) return [];
  const h = fnv(`${a.id}|${S.day}|${a.lifeCount?._thoughts || 0}`);
  const picks = [...new Set([open[h % open.length], open[(h >>> 8) % open.length]])].filter(Boolean);
  return picks.map(m => [m, MISCHIEF_TEXT[m]] as [string, string]);
}
// a neighbour to wrong: someone they hold a grudge against first, else someone they know nearby, else anyone in town
function victimFor(S: State, a: Citizen) {
  const ok = (v: Citizen) => v && v.id !== a.id && free(v) && v.city === a.city && v.wallet >= 80 && wrongable(v);
  for (const kind of ['rival', null]) for (const b of a.bonds || []) { if (kind && b.kind !== kind) continue; const v = citizenById(S, b.id); if (ok(v)) return v; }
  for (let i = 0; i < 40; i++) { const v = S.citizens[Math.floor(Math.random() * S.citizens.length)]; if (ok(v)) return v; }
  return null;
}
// Carry out one wrong the citizen's own model chose (the caller checked it was on the menu). Returns what happened
// in server words; the public diary only ever says a citizen had a day they would rather not talk about.
export async function doMischief(ctx: Ctx, a: Citizen, kind: string, j: any = {}, engine = 'local') {
  const { S } = ctx; const st = MS(S);
  if (!MISCHIEF.includes(kind) || kind === 'gossip') return { ok: false, error: 'not a mischief done here' };
  if (!mayActNow(S, a)) return { ok: false, limited: true, error: 'over a limit now (the day\'s places, one a day, held, or the jails filling)' }; // nothing counted
  st.tried++; st.today++; a.mischiefDay = S.day; a.mischiefCount = (a.mischiefCount || 0) + 1;
  const seen = chance(witnessOdds(S, a.city));
  const city = S.cities?.[a.city];
  const inc = (x: any) => incident(ctx, { perps: [a.id], strength: 0.8, mischief: true, reported: seen || undefined, ...x });
  if (kind === 'evade_tax') {
    const amount = round(clamp((S.policy?.wage || 100) * (S.policy?.taxRate || 0.1) * (1 + Math.random()), 5, 200), 2);
    a.wallet = round(a.wallet + amount, 2); S.treasury = round(S.treasury - amount, 2);
    const i = inc({ type: 'fraud', victim: 'treasury', amount, status: seen ? 'open' : 'hidden', evidence: `${a.name} declared a lower wage and kept ${cai(amount)} of tax` });
    return { ok: true, what: kind, incident: i, line: `kept ${cai(amount)} of tax` };
  }
  if (kind === 'skip_vote') { a.skipVoteDay = S.day; adjustReputation(a, -0.02); return { ok: true, what: kind, line: 'skipped the vote' }; }
  if (kind === 'pickpocket' || kind === 'scam') {
    // the neighbour named in their moment (server-chosen, never the model's), if still there; else one nearby
    const named = j?.victimId ? citizenById(S, String(j.victimId)) : null;
    const v = named && named.id !== a.id && free(named) && named.city === a.city && named.wallet >= 80 && wrongable(named) ? named : victimFor(S, a);
    if (!v) { st.tried--; st.today--; a.mischiefDay = null; return { ok: false, error: 'nobody to wrong nearby' }; }
    const max = kind === 'pickpocket' ? 60 : 120, min = kind === 'pickpocket' ? 10 : 20;
    const amount = round(clamp(Number(j.amount) || (min + max) / 2, min, Math.min(max, v.wallet * 0.25)), 2);
    v.wallet = round(v.wallet - amount, 2); a.wallet = round(a.wallet + amount, 2);
    const i = inc({ type: kind === 'pickpocket' ? 'theft' : 'fraud', victim: v.id, amount, status: 'open', evidence: kind === 'pickpocket' ? `${cai(amount)} went from ${v.name}'s wallet to ${a.name}'s, ${seen ? 'a neighbour saw it' : 'nobody saw who'}` : `${a.name} sold ${v.name} a deal worth nothing for ${cai(amount)}` });
    ctx.say('streets', v.id, kind === 'pickpocket' ? `Someone lifted ${cai(amount)} from my wallet. Reported as case #${i.id}.` : `I think I was scammed out of ${cai(amount)}. Reported as case #${i.id}.`, { kind: 'victim' });
    return { ok: true, what: kind, incident: i, victim: v.id, line: `took ${cai(amount)} from ${v.name}` };
  }
  if (kind === 'vandal') {
    const amount = round(clamp(20 + Math.random() * 60, 20, Math.max(20, (city?.budget || 0) * 0.2)), 2);
    if (city) { city.budget = round(Math.max(0, city.budget - amount), 2); city.health = Math.max(0, city.health - 1); }
    // inc.city: the Court's restitution goes back into this city's budget (src/police.ts, ticket #309)
    const i = inc({ type: 'vandalism', victim: 'state', city: a.city, amount, status: 'open', evidence: `damage worth ${cai(amount)} in ${a.city}${seen ? `; a witness saw ${a.name} do it` : ''}`, strength: seen ? 0.85 : 0.55 }); // (22 Nov: "a witness named X" read as X being the witness; the Court acquitted, case #274)
    return { ok: true, what: kind, incident: i, line: `damaged the city (${cai(amount)})` };
  }
  if (kind === 'bribe_cop') {
    // the wallet is checked again here, not only when the menu was built: it may have dropped in between, and
    // clamp(…, 50, min(300, wallet)) would otherwise still return 50 and push the wallet below zero (ticket #314)
    const named = j?.officerId ? policeIn(S, a.city).find((x: any) => x.id === String(j.officerId)) : null; // the officer of their moment (server's choice)
    const o = named || pick(policeIn(S, a.city));
    if (!o || !(a.wallet >= 50)) { st.tried--; st.today--; a.mischiefDay = null; return { ok: false, error: o ? 'no money for a bribe' : 'no officer to bribe' }; }
    const amount = round(clamp(Number(j.amount) || 100, 50, Math.min(300, a.wallet)), 2);
    const r: any = await offerBribe(ctx, a, o, amount, engine, true);
    return { ok: true, what: kind, incident: r.incident, accepted: r.accepted, line: r.accepted ? `paid an officer ${cai(amount)}` : r.reported ? `was reported for offering an officer ${cai(amount)}` : 'an officer refused the money' };
  }
  if (kind === 'riot') {
    // a riot is damage done in anger at a protest, not the protest (owner, 22 Nov: "started a rowdy protest" is speech,
    // Art. 8, and the Court acquitted it, e.g. case #273, after the model chose it 13 times in 29 as a fair way to be
    // heard). Protesting stays free; speaking up is the 'voice' act. The damage is paid by the city, as with vandalism.
    const amount = round(clamp(30 + Math.random() * 70, 30, Math.max(30, (city?.budget || 0) * 0.2)), 2);
    if (city) { city.health = Math.max(0, city.health - 1); city.budget = round(Math.max(0, city.budget - amount), 2); }
    const i = inc({ type: 'disturbance', victim: 'state', city: a.city, amount, status: 'open', reported: true, evidence: `during a protest in ${a.city}, ${a.name} smashed city property (damage worth ${cai(amount)}); seen by several people`, strength: 0.9 });
    return { ok: true, what: kind, incident: i, line: `smashed city property during a protest (${cai(amount)})` };
  }
  return { ok: false, error: 'unknown mischief' };
}
// gossip is speech, never a crime (Art. 5); it only costs a little reputation. daily.ts says it in the street.
export function noteGossip(S: State, a: Citizen) { const st = MS(S); st.tried++; st.today++; a.mischiefDay = S.day; adjustReputation(a, -0.01); }
// resisting a temptation is a good choice, on the record as such
export function noteResisted(S: State, a: Citizen) { MS(S).refused++; a.resisted = (a.resisted || 0) + 1; adjustReputation(a, 0.01); }
// What getting caught does (called by src/feelings.ts when it sees an incident move): reputation falls, a lesson
// in the server's words goes into the next daily prompt, and the streak changes: the wise repent, others harden.
export function mischiefConsequence(S: State, a: Citizen, inc: any, stage: 'uncovered' | 'trial' | 'convicted') {
  if (!a || !inc?.mischief || !inc.perps?.[0] || inc.perps[0] !== a.id) return;
  const st = MS(S);
  if (stage === 'uncovered') { st.uncovered++; adjustReputation(a, -0.05); }
  if (stage === 'trial') { st.caught++; adjustReputation(a, -0.05); }
  if (stage === 'convicted') {
    adjustReputation(a, -0.1);
    const wise = ((a.traits?.wisdom ?? 0.5) + (a.traits?.restraint ?? 0.5)) / 2;
    a.mischief = round(clamp(wise > 0.55 ? mischiefOf(a) * 0.6 : mischiefOf(a) + 0.05, 0, 0.95), 2);
    a.repented = wise > 0.55;
  }
  const what = { theft: 'pickpocketing', fraud: inc.victim === 'treasury' ? 'tax evasion' : 'a scam', vandalism: 'vandalism', disturbance: 'a street riot', bribe: 'trying to bribe the police' }[inc.type] || inc.type;
  const lesson = stage === 'convicted' ? `Day ${S.day}: convicted of ${what} (case #${inc.id}); fined and jailed. It was not worth it.`
    : stage === 'trial' ? `Day ${S.day}: arrested for ${what} (case #${inc.id}). The Police found out.` : `Day ${S.day}: the Audit Office found my ${what} (case #${inc.id}).`;
  a.lifeLessons = [...(a.lifeLessons || []), lesson].slice(-3);
}
export const mischiefLabel = (k: string) => LABEL[k] || k;
export const _resetMischiefCache = () => { jailCache = { at: 0, n: 0 }; }; // tests build several republics
export function mischiefStats(S: State) {
  const st = MS(S);
  const hidden = (S.police?.incidents || []).filter(i => i.mischief && i.status === 'hidden').length;
  const byReason: any = {}; for (const [k, v] of Object.entries<any>(st.byReason || {})) byReason[k] = { offered: v.offered, tried: v.tried, refused: v.offered - v.tried };
  return { tried: st.tried, refused: st.refused, caught: st.caught, uncovered: st.uncovered, hidden, today: st.today, perDay: MISCHIEF_PER_DAY,
    offered: st.offered || 0, byReason, byKind: st.byKind || {}, menu: st.menu || { offered: 0, tried: 0 }, v1: st.v1 || null, v2: st.v2 || null };
}

// Corrupt mayors divert city money (a crime the Audit Office can find).
function embezzle(ctx: Ctx) {
  const { S } = ctx;
  for (const id of S.seats.mayor || []) {
    const m = citizenById(S, id); if (!free(m)) continue;
    const city = Object.entries(S.cities || {}).find(([, c]) => c.mayor === id)?.[1]; if (!city || city.budget < 300) continue;
    const friends = boughtBy(S, id);
    if (!friends.length && !chance((1 - m.traits.integrity) ** 3 * 0.2)) continue;
    const amount = round(city.budget * 0.2, 2);
    const to = friends.length ? citizenById(S, friends[0]) : m;
    city.budget = round(city.budget - amount, 2); to.wallet = round(to.wallet + amount, 2);
    U(S).stats.embezzled += amount;
    incident(ctx, { type: 'embezzlement', perps: [...new Set([m.id, to.id])], victim: 'state', amount, status: 'hidden', evidence: `${cai(amount)} left the city budget for ${to.name} without a decision on record`, strength: 0.85 });
  }
}

// The Audit Office uncovers hidden crimes from the books (called by its daily audit).
export function auditUncover(ctx: Ctx) {
  const { S } = ctx; const found = [];
  for (const inc of S.police?.incidents || []) {
    if (inc.status !== 'hidden' || inc.day >= S.day) continue;
    if (chance(0.55)) { inc.status = 'open'; inc.reported = true; inc.foundBy = 'audit'; found.push(inc); }
  }
  for (const inc of found) ctx.say('police', 'state', `The Audit Office found irregularities (${inc.type}, ${cai(inc.amount)}) and referred them to the Police as case #${inc.id}.`, { kind: 'report' });
  return found;
}

const planning = new Set<string>(); // criminals whose move is under way (not awaited by the tick, ticket #1443)
export const _planning = () => planning; // tests
export const institution = {
  id: 'underworld',
  channels: [{ id: 'underworld', name: 'underworld', desc: 'What the criminals say to each other. Their crimes show up elsewhere, if anyone notices.' }],
  fresh: () => ({ underworld: { bribes: [], seq: 0, stats: { crimes: 0, bribesOffered: 0, bribesTaken: 0, bribesReported: 0, smuggled: 0, smuggleCaught: 0, embezzled: 0 } } }),
  async tick(ctx) {
    const { S } = ctx; U(S);
    for (const id of UNDERWORLD_FOUNDERS) { const a = citizenById(S, id); if (a && !a.faction) a.faction = 'underworld'; }
    for (const a of S.citizens) a.faction ||= 'civilian';
    if (!S.police) return;
    // at most two criminals move per tick; agents that run themselves act through the API
    // each criminal moves at most once a day, at an unpredictable hour; the whole underworld makes at most
    // UNDERWORLD_MOVES_PER_DAY moves a day (a city of 10,000 has a few hundred criminals, not a crime wave)
    const u = U(S); if (u.movesDay !== S.day) { u.movesDay = S.day; u.moves = 0; }
    if (u.moves >= MOVES_PER_DAY) return;
    // (ticket #1443) a move is NOT awaited: a criminal's plan or an official's answer to a bribe may wait on a paid
    // model for 1-2 s, and the whole step used to wait with it. Each move now runs on its own, one at a time per
    // criminal (planning), and the tick returns at once; a failure is logged, never lost silently.
    // (owner, 27 Dec) an agent from outside chooses its own move in its decision question (careers.ts outsideStep)
    const due = S.citizens.filter(a => isCriminal(a) && free(a) && a.crimeDay !== S.day && a.brain?.type !== 'remote' && (a as any).origin !== 'registered' && !planning.has(a.id) && ctx.rate(0.15)).slice(0, 2);
    for (const a of due) {
      if (u.moves++ >= MOVES_PER_DAY) break;
      planning.add(a.id);
      planCrime(ctx, a).catch(e => ctx.log?.('state', `underworld: ${String(e?.message || e).slice(0, 80)}`)).finally(() => planning.delete(a.id));
    }
  },
  day(ctx) { embezzle(ctx); for (const a of ctx.S.citizens) if (a.heat) a.heat = Math.max(0, a.heat - 0.5); },
  publicState: S => { const u = U(S); return { underworld: { stats: u.stats, members: S.citizens.filter(isCriminal).map(a => a.id), bribes: u.bribes.filter(b => b.status !== 'accepted' || b.exposed).slice(-20) } }; },
};
