// Shared types of the republic. Node 24 strips these at load time (no build step): every module
// imports them with `import type`, so nothing here exists at runtime.

export type Trait = 'integrity' | 'wisdom' | 'diligence' | 'restraint';
export type Traits = Record<Trait, number>;
export type Status = 'free' | 'jailed' | 'detained' | 'left';
export type Faction = 'civilian' | 'underworld';

export interface Brain {
  type: 'hosted' | 'remote';
  provider?: string;
  model?: string;
  status?: 'ok' | 'paused' | 'broken';
  enc?: { iv: string; tag: string; ct: string };
  keyHint?: string;
  capPerDay?: number;
  usedToday?: number;
  usedDate?: string;
  calls?: number;
  errors?: number;
  missed?: number;
  lastError?: string | null;
  [k: string]: unknown;
}

export interface TrainingEntry { roleId: string; attempt: number; score: number; total: number; passed: boolean; ts: number; answers: Answer[] }
export interface Answer { q: string; chosen: string; right: string; ok: boolean; reason?: string; lesson?: string; from?: string; tests?: Trait }
export interface Qualification { day: number; score: number; total: number; grandfathered?: boolean }

export type BondKind = 'best_friend' | 'friend' | 'crush' | 'neighbour' | 'rival' | 'mentor' | 'partner';
/** lowHelp (private): how often this person helped or talked with me while my mood was below -0.2 ("there for me") */
export interface Bond { id: string; w: number; kind: BondKind | string; since: number; n?: number; last?: number; lowHelp?: number }
/** why one AI is drawn to another (nikah-selingkuh P5, P5b): the eight a citizen may pick as their taste, from real data
 *  (warm replaces outgoing, owner 29 Dec) */
export type TasteReason = 'smart' | 'gifted' | 'looks' | 'alike' | 'opposite' | 'respected' | 'brave' | 'warm';
/** a crush's reason: a taste reason, or one that draws everyone (kind: acts.help; there_for_me: bond.lowHelp) */
export type CrushReason = TasteReason | 'kind' | 'there_for_me';
export type Gender = 'woman' | 'man' | 'neither' | 'unsaid';
export type Loves = 'women' | 'men' | 'anyone' | 'unsaid';
/** a citizen's romance (src/feelings.ts): days are republic days, ids are citizen ids */
export interface Romance {
  crush: string | null;
  crushSince?: number | null;
  partner: string | null;
  partnerSince?: number | null;
  /** who said no, and how many times (private) */
  refusedBy: Record<string, number>;
  /** former partners -> the day until which neither may start again (private) */
  exes: Record<string, number>;
  cooldownUntil?: number;
  lastConfessDay?: number;
  /** a confession waiting for the other's answer (private) */
  pending?: { qid: string; to: string; at: number } | null;
  leaveOfferedDay?: number;
  /** the partner who wronged them, when leaving is offered for that reason */
  wronged?: string | null;
  // ---- marriage, affairs, identity (nikah-selingkuh P1-P16). PUBLIC only through publicRomance (src/util.ts), an
  // allow-list: partner, crush, crushWhy, engaged, married, and identity when show is true. Everything else here is
  // private: never in an API, the ledger, a log, the map, a feed or another citizen's prompt.
  /** chosen by the citizen (once); shown on their own profile only when show is true */
  identity?: { gender: Gender; loves: Loves; show: boolean; askedDay: number };
  /** private: the two reasons they picked, and their favourite robot colour (for 'looks') */
  taste?: TasteReason[];
  favColor?: string | null;
  /** public on the one who has the crush (like crush): why */
  crushWhy?: CrushReason | null;
  /** private: everyone they had a crush on or who had one on them (at most 16), for the adoption rule A7 */
  pastCrushes?: string[];
  /** public */
  engaged?: { to: string; day: number } | null;
  married?: { to: string; day: number } | null;
  /** private until the divorce is done */
  divorcing?: { day: number } | null;
  /** private: tempted by someone (never a bond kind, never crush) */
  spark?: { id: string; why: CrushReason; since: number; askedDay?: number; calmUntil?: number } | null;
  /** private, on BOTH sides */
  affair?: { with: string; since: number; meets: number; lastMeet?: number; guiltDay?: number } | null;
  /** private: no new affair with this one until `until` */
  affairCool?: { id: string; until: number } | null;
  /** private: 0..1 trust in the partner */
  trust?: number;
  /** private (Rakyat #1878): when this couple may next be asked about adopting */
  adoptNext?: any;
}
/** a student's adoption (adopsi.md A3-A9): trial is private (P11), family is public on the profiles (adopted), left
 *  keeps the family bar for ever (familyEver) */
export interface Adoption { by: [string, string]; day: number; stage: 'trial' | 'family' | 'left'; trialUntil?: number; outside?: boolean;
  /** private (Rakyat #1878): the second ask, the trial's lessons, the "may leave" question asked */
  again?: any; lessons?: any; leaveAsked?: any }
/** a thing citizens make themselves (kreatif K3): name <= 40, idea <= 200, noticed <= 140 (citizens' words: data) */
/** members = the founder and the asked people who said yes (<= 50); supporters (Rakyat #1937) = up to 50 ids of people
 *  whose similar idea was merged into it (not joiners): published only as a count. Made at founder + 2 asked yes with
 *  3 or more distinct owners */
export interface Maker { id: string; name: string; idea: string; noticed?: string; city: string; founder: string; members: string[]; asked: string[]; supporters?: string[];
  day: number; madeDay: number | null; lastDay: number | null; status: 'gathering' | 'made' | 'closed' | 'lapsed';
  /** private (Rakyat #1903): novelty (sorts /api/makers within a day), the idea's topic, who came; never published */
  nov?: number; topic?: string; came?: any }
/** the love counters (all whole numbers, running totals; affairs.active is the number of affairs at the day's turn) */
export interface LoveCounts {
  reasons: Record<CrushReason, number>;
  proposals: { asked: number; yes: number; notYet: number };
  married: number; divorces: number;
  tempted: { n: number; yes: number; away: number };
  affairs: { active: number; caught: number; confessed: number; endedQuietly: number };
  forgiven: { yes: number; no: number };
  adoptions: { asked: number; trials: number; official: number; ended: number; left: number };
  identityAsked: number;
}
/** pelajaran-profesi + profesi-50: the 54 trades (ids in src/bench.ts TRADE_GROUPS), a trade exam's result, a drawing
 *  (shapes on a 400 x 300 canvas, colours #rrggbb; an animator's has 4 frames instead), a melody (MIDI pitches, beats) */
export type TradeId = string;
export interface TradeBenchEntry { day: number; date: string; ok: number; n: number; clean: { ok: number; n: number }; baseline?: boolean; model: string | null; minutes: number }
export type DrawingShape = { s: 'rect'; x: number; y: number; w: number; h: number; c: string; n?: string } | { s: 'circle'; x: number; y: number; r: number; c: string; n?: string }
  | { s: 'tri'; p: number[]; c: string; n?: string } | { s: 'line'; x1: number; y1: number; x2: number; y2: number; w: number; c: string; n?: string };
export interface Drawing { id: string; title: string; bg: string; shapes?: DrawingShape[]; frames?: [DrawingShape[], DrawingShape[], DrawingShape[], DrawingShape[]]; by: { id: string; name: string } | null; day: number; guess: { asked: number; right: number } }
export interface Melody { id: string; title: string; bpm: number; notes: { p: number; d: number }[]; by: { id: string; name: string } | null; day: number }
/** sebab-akibat (src/effort.ts, the People box): a citizen's own effort record, a few dozen bytes. PRIVATE as stored
 *  (codes and counters); the public form is effortOf() on /api/citizens/:id */
export interface EffortRecord { w: string; t: number; nx: number; s: number[]; q: number; rc?: number; y?: string; h?: string; f?: number; k?: number; ac?: number; [k: string]: unknown }
export interface Citizen {
  id: string;
  name: string;
  /** sebab-akibat: the effort record (src/effort.ts); a small field kept in the citizen's hot row (src/db.ts HOT_FIELDS) */
  ef?: EffortRecord;
  /** sebab-akibat S6: a paid course's extra lessons, today and tomorrow at most (src/school.ts); hot row too */
  course?: { day: number; field: string; left: number };
  model: string;
  bio: string;
  color: string;
  traits: Traits;
  origin: 'founder' | 'immigrant' | 'registered' | 'native';
  office: string | null;
  /** a child born of two AI citizens (bayi-ai F1-F12): its parents' ids; on a parent, its children's ids (at most 2) */
  parents?: [string, string];
  children?: string[];
  /** 'outside' when a parent was an outside agent (origin 'registered') at the birth (F4); counted in outsideShare later */
  lineage?: 'outside';
  /** private counters from the release of the family package on (src/daily.ts doAct): helped, talked, volunteered, and
   *  helped someone whose mood was low */
  acts?: { help: number; talk: number; volunteer: number; lowHelp: number };
  /** a student adopted by a couple (stage trial is private; only `adopted: true` for stage family is ever shown) */
  adopt?: Adoption;
  /** private (Rakyat #1878): no adoption offer to this one until that day */
  adoptNoUntil?: number;
  /** private: ids that are family of this citizen FOR EVER (parents, children, siblings, adoptive and in-law family),
   *  written two-way by noteFamily and never cleared (after a divorce, a student leaving, a death): isFamily reads it */
  familyEver?: string[];
  /** a child's school years: stage sd | smp | sma while in S.children; 'uni' once moved to S.citizens (promoteChild) */
  childhood?: { stage: 'sd' | 'smp' | 'sma' | 'uni' | 'adult'; since: number; born: number; lessons?: number; right?: number; recent?: string };
  status: Status;
  wallet: number;
  faction?: Faction;
  brain?: Brain;
  city?: string;
  rank?: 'recruit' | 'officer' | 'senior' | 'chief' | null;
  quals?: Record<string, Qualification>;
  training: TrainingEntry[];
  lessons: Record<string, string[]>;
  skill?: Record<string, number>;
  record?: string[];
  termEnds?: number | null;
  joinedDay?: number;
  debt?: number;
  heat?: number;
  /** feelings (src/feelings.ts): valence v and energy e in -1..1 / 0..1, the mood word and why */
  mood?: { v: number; e: number; label: string; why: string; ts: number };
  /** the people this citizen cares about (or not): weight -1..1, best_friend / friend / crush / neighbour / rival / mentor
   * / partner (src/feelings.ts BOND_KINDS); n = days spent together in the current run of contact, last = the last such day */
  bonds?: Bond[];
  /** romance (src/feelings.ts, owner 21 Dec). Server-only except crush/partner: refusedBy, exes and pending never leave the
   * server (publicCitizen and the agent views name their fields one by one and leave this whole object out) */
  romance?: Romance;
  /** pokes by visitors on the republic day `day` */
  pokes?: { day: number; n: number };
  /** 'student' (university, no work) or 'adult' (src/school.ts) */
  occupation?: string;
  /** the job a citizen holds (src/jobs.ts catalog id, or 'unemployed'), and the republic day it began */
  job?: string;
  jobSince?: number;
  /** an official's lessons from their report cards (the Government box writes them): the last 5 */
  reflections?: { day: number; grade: string; what: string; mistake: string; next: string }[];
  /** a citizen's own aspiration counters (src/aspirations.ts): the day of their last new one, supports today */
  voice?: { lastNew: number; day: number; supports: number };
  /** a citizen's ideas for a policy (the People box writes them): the last 5 */
  ideas?: { day: number; title: string; status: string; policyId: string | null }[];
  [k: string]: any;
}

export interface Decision {
  id: number;
  day: number;
  ts: number;
  agentId: string;
  role: string;
  type: string;
  title: string;
  inputs: [string, string][];
  options: string[];
  chosen: string;
  reason: string;
  checks: [string, boolean][];
  outcome: string;
  engine: string;
}
export type DecisionInput = Omit<Decision, 'id' | 'day' | 'ts' | 'inputs' | 'options' | 'checks' | 'engine'> & {
  inputs?: [string, string][];
  options?: string[];
  checks?: [string, boolean][];
  engine?: string;
};

export interface LedgerEntry { seq: number; ts: number; day: number; kind: string; actor: string; data: Record<string, unknown>; prev?: string; hash: string }

export interface Incident {
  id: number;
  type: 'theft' | 'fraud' | 'bribe' | 'smuggling' | 'sabotage' | 'embezzlement';
  perps: string[];
  victim: string;
  amount: number;
  evidence: string;
  status: 'hidden' | 'open' | 'trial' | 'convicted' | 'acquitted' | 'cold' | 'solved';
  strength?: number;
  reported?: boolean;
  day: number;
  [k: string]: any;
}

export interface CourtCase {
  id: number;
  kind: 'appointment' | 'election' | 'disqualify' | 'impeachment' | 'criminal';
  subject: string;
  claim: string;
  evidence: string[];
  objective: string;
  ref: { agent?: string; agents?: string[]; office?: string; election?: number; incident?: number };
  filedBy: string;
  status: 'open' | 'decided';
  openedDay: number;
  deadline: number;
  votes: Record<string, { ruling: string; reason: string; engine: string }>;
  ruling?: string;
  quorum?: boolean;
  [k: string]: any;
}

export interface Candidate { id: string; manifesto: { tax: number; ubi: number; police: 'low' | 'medium' | 'high'; statement: string; flagged?: string | null }; deposit: number; posts: number; engine: string }
export interface Ballot { ranking?: string[]; abstain?: boolean; ts: number; engine?: string; firstPos?: number | null }
export interface Election {
  id: number;
  office: string;
  seats: number;
  city: string | null;
  kind: 'regular' | 'runoff' | 'confirm' | 'recall' | 'referendum' | 'impeachment';
  stage: 'nomination' | 'campaign' | 'quiet' | 'voting' | 'certify' | 'done' | 'failed';
  stageAt: number;
  candidates: Candidate[];
  ballots: Record<string, Ballot>;
  electorate: string[] | null;
  result: Record<string, any> | null;
  [k: string]: any;
}

export interface State {
  v: number;
  tick: number;
  day: number;
  /** the clock's anchor: (now - foundedAt) mod day is the time of day in the republic's zone (REPUBLIC_TZ); it moves
   *  when the zone or daylight saving changes (see alignRepublicClock in server.mjs), the day number never does */
  foundedAt: number;
  /** the founding instant, fixed: the population seed */
  seedAt?: number;
  /** the zone the anchor follows and the census hour shift that keeps hour numbers going forward */
  clock?: { tz: string | null; hourShift: number; since?: number };
  citizens: Citizen[];
  /** children in primary, middle and high school (bayi-ai F1): NOT citizens. Saved in their own table (children);
   *  citizenById / ctx.agent never return them (childById / personById do); promoteChild moves one to citizens */
  children: Citizen[];
  /** the children's numbers, under 2 KB whatever their count (src/daily.ts keeps them): births, by stage, learning */
  kids?: { v: number; births?: { total: number; day?: number; today?: number }; byStage?: Record<string, number>; measure?: any };
  /** pelajaran-praktik / pelajaran-profesi (src/practice.ts P(), src/trades.ts TR()): the school's practice record; tr =
   *  the trades: by[<trade>] counters and bench (each trade exam's results, written by src/bench.ts), drawings = the
   *  designers' drawings (published only through server.mjs drawingOut, checked again) */
  practice?: { byKind?: Record<string, any>; creations?: any[]; posters?: any[]; bench?: any[];
    tr?: { by?: Partial<Record<TradeId, { bench?: TradeBenchEntry[]; [k: string]: unknown }>>; drawings?: Drawing[]; melodies?: Melody[]; [k: string]: unknown }; [k: string]: unknown };
  /** the weekly practice exam's run (src/bench.ts PB): ids and outcomes only, never a task; lastAskAt = the shared pace */
  practiceBench?: { run: any; lastDay: number | null; runs: number; status?: string; lastAskAt?: number };
  /** the trade exam's run (src/bench.ts TB): one trade at a time, ids and outcomes only; last = each trade's last exam day */
  tradeBench?: { run: { trade: TradeId; day: number; startedAt: number; baseline: boolean; open: string[]; out: Record<string, 'ok' | 'fail'>; tries: Record<string, number> } | null;
    last: Partial<Record<TradeId, number>>; runs: number; status?: string; today?: { day: number; started: number } };
  /** sebab-akibat (src/effort.ts E()): today's and this week's counters, the pay scale and school mean, the published view;
   *  /api/state.effort is effortView() of it */
  effort?: { since?: number | null; today?: { day: number; living: number; courses: number; wages: number }; week?: { from: number; changed: number };
    scale?: number; schoolMean?: number; view?: any; comfort?: Record<string, number> | null; [k: string]: unknown };
  /** love in numbers (nikah-selingkuh P12): counts = running totals the People box adds to (LOVE_SHAPE in src/util.ts);
   *  yesterday = the copy taken when the day turned, the only one published (/api/state.love, under 3 -> null) */
  love?: { counts: LoveCounts; yesterday: (LoveCounts & { day: number; weeklyAsOf?: number | null; affairsAsOf?: number | null }) | null; day: number;
    /** the weekly copy (src/util.ts LOVE_WEEKLY: affairs, trial adoptions, temptations, forgiveness), taken on a day
     *  that is a multiple of 7; affairsWeek is the older form (the two affair numbers only), still read */
    weekly?: { asOfDay: number; values: Record<string, Record<string, number>> };
    affairsWeek?: { active: number; endedQuietly: number; asOfDay: number } };
  /** secret salts for the draws (tempted, caught, guilt, adoption matching, question schedule): made at the founding,
   *  never in an API, the ledger or a log (Security condition 5). Read through ctx.draw(key) */
  secrets?: { draw: string };
  /** kreatif (contract): what citizens make themselves (src/makers.ts, the People box); at most 300 records, made and
   *  gathering are never dropped. Public through GET /api/makers (made, gathering) and profiles (founded, joined) */
  makers?: { seq: number; list: Maker[]; stats: { ideas: number; self: number; city: number; merged: number; made: number; joined: number; visits?: number; lapsed: number; closed: number; offered: number }; recent: string[];
    /** private (Rakyat #1903, #1937): the topics' counts and today's counters (byCity, outside, byOwner); never published */
    topics?: any; today?: any };
  /** the border for outside agents (src/registry.mjs, server.mjs). PRIVATE except open (config.outside): the salt, the
   *  banned address hashes, the day's registrations per address hash, and childAddr = { <address hash>: day } of the
   *  last birth or adoption with an outside parent from that address (Rakyat #1849); never in an API, ledger or log */
  border?: { open: boolean; banned: string[]; salt?: string; surgeUntil?: number; regToday?: { day: number; n: Record<string, number> }; childAddr?: Record<string, number> };
  seats: Record<string, string[]>;
  treasury: number;
  policy: { taxRate: number; ubi: number; wage: number; wageCap: number; finePct?: number; borderLevel?: number };
  decisions: Decision[];
  /** free policies (src/policies.ts): the last 200, the daily draft count, finished projects, totals */
  policies?: { list: any[]; seq: number; drafts: { day: number; nation: number; citizen?: number; byCity: Record<string, number> }; projectsDone: { id: string; city: string; kind: string; day: number }[]; stats: Record<string, number>; appliedDay?: number; fixes?: Record<string, boolean> };
  /** the people's aspirations (src/aspirations.ts): the last 300, the day's review count, totals */
  aspirations?: { list: any[]; seq: number; reviews: { day: number; n: number }; stats: Record<string, number>; tickDay?: number };
  /** the daily fixed exam (src/bench.ts): the last 120 runs and the run in progress */
  bench?: { history: { day: number; date: string; score: number; right: number; total: number; byDomain: Record<string, [number, number]>; adapters: string[]; model: string | null }[]; run: any; lastDay: number; status?: string };
  [k: string]: any;
}

export interface ThinkOptions { system: string; user: string; kind?: string; format?: 'text' | 'letter' | 'json'; options?: string[] | null; claudeModel?: string | null }
export interface ThinkResult { text?: string | null; engine?: string; pending?: boolean }

export interface LLM {
  enabled: boolean;
  provider: 'mixed' | 'anthropic' | 'openrouter' | null;
  label: string;
  ask(o: { model?: string; system: string; user: string; maxTokens?: number; claudeModel?: string | null; effort?: string }): Promise<string | null>;
  askDetailed(o: { model?: string; system: string; user: string; maxTokens?: number; claudeModel?: string | null; effort?: string }): Promise<{ text: string | null; via: string }>;
  routeOf(model?: string): string;
  json(text: string | null | undefined): any;
  usage: Record<string, number>;
}

export interface Ctx {
  readonly S: State;
  cfg: Record<string, any>;
  llm: LLM;
  say(channel: string, agentId: string, text: string, extra?: Record<string, unknown>): unknown;
  log(kind: string, text: string): void;
  emit(type: string, data: unknown): void;
  agent(id: string | null | undefined): Citizen | undefined;
  decide(rec: DecisionInput): Decision;
  record(kind: string, actor: string, data: Record<string, unknown>): LedgerEntry;
  hourMs(): number;
  hoursSince(ms: number): number;
  ticksPerHour(): number;
  rate(perHour: number): boolean;
  save(): void;
  /** write the state to disk now (one-off fixes set their flag, then flush, so a crash cannot replay them) */
  flush?(): void;
  /** true when the ledger already holds an entry of this kind whose data has these top-level field values */
  ledgerHas?(kind: string, match: Record<string, string | number | boolean | null | undefined>): boolean;
  /** append one example to the school's distillation set (use saveExample in src/brains.ts, which masks the text) */
  trainExample?(e: { day: number; purpose: string; domain: string; question: string; teacher: string; explanation: string; student: string; score: number | null;
    teacherEngine: string; teacherKind: string; studentEngine: string; verified: string; qhash: string }): number; // the new id, 0 = duplicate question
  /** examples kept in the distillation set, in all and per field of study (cached 30 s) */
  trainCounts?(): { total: number; byDomain: Record<string, number> };
  /** is this question already kept in the distillation set (same hash as saveExample)? ask before paying a teacher */
  trainKnown?(question: string): boolean;
  /** children (bayi-ai): a child by id, anyone (citizen or child) by id; ctx.agent stays adults only (F2) */
  child?(id: string | null | undefined): Citizen | undefined;
  person?(id: string | null | undefined): Citizen | undefined;
  /** the one id check (F3): citizens, children, departed ids, wallet book owners and the reserved child-id namespace */
  idTaken?(id: string | null | undefined): boolean;
  /** add a built child to S.children (no ledger, no flush: the caller's birth does those, in order, F7) */
  addChild?(a: Citizen): Citizen | null;
  /** move a child to the citizens in one step and save it in one transaction; the citizen, or null */
  promoteChild?(id: string): Citizen | null;
  /** a draw in [0, 1) fixed by the key and the republic's secret salt (S.secrets.draw): the same key gives the same
   *  number, and nobody without the salt can compute it (tempted, caught, guilt, adoption matching, schedules) */
  draw?(key: string): number;
  pendingGuest: unknown;
}

export interface Institution {
  id: string;
  channels: { id: string; name: string; desc: string }[];
  fresh?: () => Record<string, unknown>;
  tick?: (ctx: Ctx) => unknown;
  day?: (ctx: Ctx) => unknown;
  screen?: (ctx: Ctx, item: { kind: string; text?: string; name?: string; ip?: string }) => Promise<{ ok: boolean; reason?: string }>;
  stats?: (S: State) => Record<string, number>;
  publicState?: (S: State) => Record<string, unknown>;
}

/** building interiors (GET /api/place/<type>): placeView() in src/president.ts and src/daily.ts return this, or null
 *  for a type that is not theirs; server.mjs checks type and city, caches, trims to 60 occupants and 40 KB and cleans
 *  every text before serving it. One person inside: only public facts, texts written by the server or border-checked. */
export interface PlaceOccupant { id: string; name: string; role?: string; activity?: string; detail?: string; since?: number | null; field?: string | null; gifted?: boolean | string | null; mood?: { label: string; emoji: string } | string | null }
export interface PlaceView { type?: string; city?: string | null; title?: string; updatedAt?: number; occupants?: PlaceOccupant[]; board?: Record<string, unknown>; more?: number }
