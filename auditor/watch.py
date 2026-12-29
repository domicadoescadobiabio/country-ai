"""Alarm rules for the monitor, each worked out from the latest public data.

Every rule is recomputed from fresh `/api/state`, `/api/health` and `/api/ledger` data at every
observation, so an alarm closes by itself as soon as its condition is gone (no stale snapshot keeps
it alive). An alarm is a dict {key, box, text}; the key is stable, so the monitor reports only
transitions (opened / closed) and never raises an alarm about other alarms.
"""
from __future__ import annotations

import json
import re
import time

REPEAT_WINDOW = 30          # last N street chat lines
REPEAT_SHARE = 0.30         # alarm when this share or more are repeats of a line in the window
MONOTONE_WINDOW_S = 2 * 3600  # daily-life acts are compared over the last two hours
MONOTONE_MIN_NEW = 200      # fewer new thoughts than this (the republic's night): no verdict
MONOTONE_SHARE = 0.70       # one act above this share of the new thoughts is monotone
SCHOOL_WINDOW_S = 3600      # lessons / train queue are judged over the last hour
QUEUE_GROWTH = 10           # queuedTrain rising at every observation by at least this much in total
BUDGET_FULL_SHARE = 0.9     # a share of the model purse this full counts as spent
BUDGET_PACE_MARGIN = 0.35   # government spending this far ahead of the hour of the day is a warning
IDEAS_TOP3_SHARE = 0.80    # the 3 biggest topics' share of the week's ideas (K8 target < 0.5)
IDEAS_MIN_DAYS = 7         # ... judged only after this many days of data
IDEAS_MIN = 30             # ... and this many ideas
IDEAS_REVIEW_DAYS = 4      # an idea waiting longer than this for its review
IDEAS_CLEAR_PER_DAY = 40   # ASPIRATION_LIMITS.overduePerDay: the offline rule clears this many overdue ideas a day
AFFAIRS_SHARE = 0.30      # active affairs above this share of the couples
LOVE_MIN_ANSWERS = 20      # a question needs this many answers before 0% / 100% means something
# Reference (#1883): one owner's agents win the presidency at WINNING SHARE 0.144 of 11,000 citizens (printed by
# `node scripts/smoke-institutions.mjs --offline`). These three thresholds stay below it: review them if that number
# changes after the election rules change.
OUTSIDE_POWER_WARN = 0.08  # outside agents as a share of the citizens: warning
OUTSIDE_POWER_ALARM = 0.12  # ... alarm (below the winning share 0.144)
OWNER_SHARE = 0.05         # largest outside owner's share of an election's ballots
KIDS_PER_DAY = 20         # children born a day at most (KIDS_PER_DAY, unless the state says otherwise)
KIDS_OUTSIDE_PER_DAY = 5   # ... of them with a parent from outside (KIDS_OUTSIDE_PER_DAY)
KIDS_TEACH_SLACK_USD = 0.01  # rounding of the published spend
OUTSIDE_PER_HOUR = 150    # outside agents registered in an hour above this is an alarm
OUTSIDE_PER_DAY = 500      # ... or in a day
OUTSIDE_SHARE = 0.20       # share of a finished election's ballots cast by outside agents
SAVE_SLOW_MS = 2000        # a routine state save slower than this is an alarm
FULL_SAVE_GRACE_S = 3600    # the full save after a day rollover must show within an hour
TAX_CLIFF_DAYS = 3         # warn this many days before a nation tax rise ends with nothing to follow it
COURT_SURGE = 2.0          # criminal trials today at least this many times the day before is a sharp rise
COURT_MIN_TRIALS = 20       # ... and at least this many trials (a quiet day doubling from 2 to 4 is no surge)
RUNWAY_DAYS = 5.0           # treasury left at the net UBI burn
REJECTED_SHARE = 0.5        # gov.rejectedShare above this for a whole day
SEATS_STUCK_S = 12 * 3600   # seats filled unchanged this long
RUNNING_STAGES = ("nomination", "campaign", "quiet", "voting", "certify")
STAGE_GRACE_MS = 15 * 60 * 1000  # a stage may close a few ticks after stageEndsAt
PENDING_STALE_S = 3600      # a cabinet nomination unchanged this long is stuck
EXAM_FAIL_SHARE = 0.50      # Academy entrance exams failed in a day
EXAM_MIN_SESSIONS = 4
RULE_RIGHT_SHARE = 0.40     # rule questions answered right in a day
RULE_MIN_ASKED = 10
RECALLS_PER_DAY = 3
LLM_RISING_OBS = 3          # a model's error count rose in this many observations in a row
EXPECTED_ONCE = ("pardon", "correction")  # at most one entry per (citizen, case)


def _alarm(key: str, box: str, text: str) -> dict:
    return {"key": key, "box": box, "text": text}


def _num(x) -> float | None:
    """A number from the public state, or None for anything else (bools, strings, missing)."""
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) else None


# ---------------------------------------------------------------- people
def street_repeats(state: dict, window: int = REPEAT_WINDOW, share: float = REPEAT_SHARE) -> dict:
    """Repeated lines among the last `window` street chat messages of this very state."""
    msgs = [m for m in ((state.get("feed") or {}).get("streets") or []) if (m.get("kind") or "chat") == "chat"]
    last = [" ".join(str(m.get("text") or "").lower().split()) for m in msgs[-window:]]
    repeats = len(last) - len(set(last))
    return {"window": len(last), "repeats": repeats, "share": round(repeats / len(last), 3) if last else 0.0}


def monotone(state: dict, memo: dict, now: float) -> dict | None:
    """Share of the top act among thoughts of the last ~2 hours (not the cumulative counter, which keeps
    one night of resting alive for hours); skipped under MONOTONE_MIN_NEW new thoughts (the republic's night)."""
    daily = state.get("daily") or {}
    acts = {k: int(_num(v) or 0) for k, v in (daily.get("byAct") or {}).items()}
    snaps = memo.setdefault("acts", [])
    if (daily.get("clock") or {}).get("awake") is False:
        # the republic's night: citizens sleep, no verdict, and the morning starts a fresh window
        snaps.clear()
        memo["actsWindow"] = {"minutes": 0, "new": 0, "byAct": {}, "asleep": True}
        return None
    if snaps and any(acts.get(k, 0) < v for k, v in snaps[-1][1].items()):
        snaps.clear()  # the counters were reset (new byAct version)
    snaps.append((now, acts))
    snaps[:] = [s for s in snaps if now - s[0] <= MONOTONE_WINDOW_S]
    base = snaps[0][1]
    delta = {k: v - base.get(k, 0) for k, v in acts.items() if v - base.get(k, 0) > 0}
    total = sum(delta.values())
    memo["actsWindow"] = {"minutes": int((now - snaps[0][0]) / 60), "new": total, "byAct": delta}
    if total < MONOTONE_MIN_NEW:
        return None
    top, n = max(delta.items(), key=lambda kv: kv[1])
    if n / total > MONOTONE_SHARE:
        return _alarm("rakyat:monotone", "rakyat",
                      f"{round(100 * n / total)}% of the last {total} thoughts ({memo['actsWindow']['minutes']} min) chose \"{top}\"")
    return None


def school_training(state: dict, memo: dict, now: float) -> list[dict]:
    """Over the last hour, while the local brain is online: lessons must rise, train answers must not
    expire, and the train queue must not keep growing."""
    lb, school = state.get("localBrain") or {}, state.get("school") or {}
    cur = {k: _num(v) for k, v in (("lessons", school.get("lessons")), ("trainExpired", lb.get("trainExpired")),
                                   ("queuedTrain", lb.get("queuedTrain")))}
    hist = memo.setdefault("school", [])
    if hist and cur["lessons"] is not None and hist[-1][1]["lessons"] is not None and cur["lessons"] < hist[-1][1]["lessons"]:
        hist.clear()  # counters restarted (deploy or a new day)
    hist.append((now, cur))
    hist[:] = [h for h in hist if now - h[0] <= SCHOOL_WINDOW_S + 900]
    memo["schoolWindow"] = {"minutes": int((now - hist[0][0]) / 60), **cur}
    if not lb.get("online") or now - hist[0][0] < SCHOOL_WINDOW_S:
        return []
    base = hist[0][1]  # the oldest snapshot of the (trimmed) window, about an hour ago
    out = []
    if cur["lessons"] is not None and base["lessons"] is not None and cur["lessons"] <= base["lessons"]:
        out.append(_alarm("rakyat:school-stalled", "rakyat", f"school.lessons has not risen in an hour ({cur['lessons']:.0f})"))
    if cur["trainExpired"] is not None and base["trainExpired"] is not None and cur["trainExpired"] > base["trainExpired"]:
        out.append(_alarm("rakyat:train-expired", "rakyat",
                          f"localBrain.trainExpired rose {base['trainExpired']:.0f} → {cur['trainExpired']:.0f} in an hour"))
    q = [h[1]["queuedTrain"] for h in hist if h[1]["queuedTrain"] is not None]
    if len(q) >= 3 and all(b > a for a, b in zip(q, q[1:])) and q[-1] - q[0] >= QUEUE_GROWTH:
        out.append(_alarm("rakyat:train-queue", "rakyat",
                          f"localBrain.queuedTrain kept growing for an hour ({q[0]:.0f} → {q[-1]:.0f})"))
    return out


def local_brain(state: dict) -> dict | None:
    lb = state.get("localBrain") or {}
    if not lb.get("online"):
        return None
    runner = lb.get("runner")
    if not runner:
        return _alarm("rakyat:runner-old", "rakyat",
                      "local brain is online but sends no `runner` info: the old runner is still running, restart it")
    try:
        version = float(runner.get("version") or 0)
    except (TypeError, ValueError):
        version = 0
    if version < 2:
        return _alarm("rakyat:runner-old", "rakyat", f"local brain runner version {runner.get('version')} < 2: restart it")
    return None


# ---------------------------------------------------------------- government
def _votes(pending: dict) -> int:
    v = pending.get("votes")
    return len(v) if isinstance(v, (list, dict)) else int(v or 0)


def cabinet_pending(state: dict, memo: dict, now: float) -> dict | None:
    """A nomination is stuck when the same post/agent gains no vote for an hour, or has been open a full day."""
    pending = (state.get("cabinet") or {}).get("pending")
    if not pending:
        memo.pop("pending", None)
        return None
    sig = json.dumps([pending.get("post"), pending.get("agent")])
    votes = _votes(pending)
    seen = memo.get("pending")
    if not seen or seen["sig"] != sig or votes > seen["votes"]:
        memo["pending"] = seen = {"sig": sig, "votes": votes, "since": now}
    what = f"{pending.get('post')} → {pending.get('agent')} ({votes} votes)"
    day, opened = state.get("day"), pending.get("since")
    if isinstance(day, (int, float)) and isinstance(opened, (int, float)) and day - opened >= 1:
        return _alarm("pemerintah:cabinet-stuck", "pemerintah", f"cabinet nomination open since day {opened}: {what}")
    if now - seen["since"] > PENDING_STALE_S:
        mins = int((now - seen["since"]) / 60)
        return _alarm("pemerintah:cabinet-stuck", "pemerintah", f"cabinet nomination gained no vote for {mins} min: {what}")
    return None


def leader_budget(state: dict, memo: dict) -> list[dict]:
    """Leaders must not drop to offline because the day's model budget ran out early.

    The government's share is `budget.daily - budget.train.daily` (e.g. 45 - 38 = 7 USD while the school takes the
    Claude credits). A refused leader call counts only when the purse is nearly empty: a few refusals at low
    spend are the per-minute pacing, not an empty budget."""
    b = state.get("budget") or {}
    train = b.get("train") or {}
    daily, train_daily = _num(b.get("daily")), _num(train.get("daily")) or 0.0
    spent, train_spent = _num(b.get("spent")) or 0.0, _num(train.get("spent")) or 0.0
    denied = _num((b.get("denied") or {}).get("leader")) or 0.0
    hour = _num((((state.get("daily") or {}).get("clock")) or {}).get("hour"))
    if not daily:
        return []
    gov_cap = max(daily - train_daily, 0.0)
    prev = memo.get("budget")
    memo["budget"] = {"day": b.get("day"), "deniedLeader": denied}
    memo["budgetView"] = {"govCap": round(gov_cap, 2), "govSpent": round(spent, 4), "trainSpent": round(train_spent, 4),
                          "leader": _num(b.get("leader")), "official": _num(b.get("official")), "deniedLeader": denied}
    full = spent >= BUDGET_FULL_SHARE * gov_cap or spent + train_spent >= BUDGET_FULL_SHARE * daily
    out = []
    new_denied = denied - prev["deniedLeader"] if prev and prev.get("day") == b.get("day") else 0.0
    if new_denied > 0 and full:
        out.append(_alarm("negara:leader-offline", "negara",
                          f"leaders refused {new_denied:.0f} model call(s) and fell back offline: the government spent "
                          f"${spent:.2f} of its ${gov_cap:.2f} share (training ${train_spent:.2f} of ${train_daily:.2f}, "
                          f"day total ${daily:.2f})" + (f" at {hour:.0f}:00" if hour is not None else "")))
    if hour is not None and 0 < hour < 20 and gov_cap > 0 and spent / gov_cap > hour / 24 + BUDGET_PACE_MARGIN:
        out.append(_alarm("negara:leader-budget-pace", "negara",
                          f"government budget burning ahead of the day: ${spent:.2f} of ${gov_cap:.2f} spent by {hour:.0f}:00 "
                          f"({100 * spent / gov_cap:.0f}%, pace {100 * hour / 24:.0f}%); leaders may go offline before night"))
    return out


def criminal_trials_by_day(court_cases: list[dict]) -> dict:
    """Criminal cases opened per republic day, from the ledger's `court_case` entries (the state lists only some)."""
    out: dict = {}
    for e in court_cases:
        if (e.get("data") or {}).get("kind") == "criminal":
            out[e.get("day")] = out.get(e.get("day"), 0) + 1
    return out


def mischief(state: dict, trials_by_day: dict | None = None) -> tuple[dict, dict | None]:
    """Citizens' small wrongs per day against their cap, with the day's temptations taken and criminal trials.

    `daily.mischief.today` must never pass `daily.mischief.perDay` (MISCHIEF_PER_DAY caps the whole republic).
    `daily.moments.temptation.taken` (citizen moments) and the criminal cases opened today are kept for the log;
    the count comes from the ledger when given, else from the (partial) `court.cases` list of the state."""
    d = state.get("daily") or {}
    m = d.get("mischief") or {}
    today, per_day = _num(m.get("today")), _num(m.get("perDay"))
    taken = _num((((d.get("moments") or {}).get("temptation")) or {}).get("taken"))
    day = state.get("day")
    cases = (state.get("court") or {}).get("cases") or []
    if trials_by_day is not None:
        trials, source = trials_by_day.get(day, 0), "ledger"
    else:
        trials, source = sum(1 for c in cases if c.get("kind") == "criminal" and c.get("openedDay") == day), "state"
    tried, caught = _num(m.get("tried")), _num(m.get("caught"))
    view = {"today": today, "perDay": per_day, "temptationTaken": taken, "criminalTrialsToday": trials,
            "trialsFrom": source, "tried": tried, "caught": caught,
            "caughtShare": round(caught / tried, 3) if tried and caught is not None else None,
            "capReached": bool(per_day) and today is not None and today >= per_day}
    if today is not None and per_day is not None and today > per_day:
        return view, _alarm("rakyat:mischief-cap", "rakyat",
                            f"daily.mischief.today {today:.0f} is over its cap perDay {per_day:.0f} on day {day} "
                            f"(temptations taken {taken if taken is not None else '-'}, criminal trials today {trials})")
    return view, None


def _mischief_by_day(state: dict, memo: dict) -> None:
    """Per republic day: did mischief reach its cap, and how many of the day's tries were caught.

    `daily.mischief.tried/caught` are running totals; the day's share is the rise since the first observation
    of that day (the last value seen for a day is kept, so a monitor run builds a day-by-day table)."""
    m = (state.get("daily") or {}).get("mischief") or {}
    day = state.get("day")
    tried, caught = _num(m.get("tried")), _num(m.get("caught"))
    if not isinstance(day, int) or tried is None or caught is None:
        return
    days = memo.setdefault("mischiefByDay", {})
    row = days.setdefault(day, {"triedStart": tried, "caughtStart": caught})
    if tried < row["triedStart"] or caught < row["caughtStart"]:
        row.update(triedStart=tried, caughtStart=caught)  # counters were reset (a new window)
    d_tried, d_caught = tried - row["triedStart"], caught - row["caughtStart"]
    row.update(today=_num(m.get("today")), perDay=_num(m.get("perDay")), tried=d_tried, caught=d_caught,
               caughtShare=round(d_caught / d_tried, 3) if d_tried else None,
               capReached=bool(m.get("perDay")) and (_num(m.get("today")) or 0) >= (_num(m.get("perDay")) or 0))
    memo["mischiefDays"] = {d: {k: v for k, v in r.items() if not k.endswith("Start")} for d, r in sorted(days.items())[-7:]}


def tax_cliff(state: dict, policies: list[dict] | None) -> dict | None:
    """A nation tax rise in force is about to end with no other tax rise proposed or in force to follow it.

    `gov.taxPerDay`/`runwayDays` include a `tax_delta` policy while it runs (e.g. pol-7, +2 points until day 37);
    when it lapses the deficit jumps back. Warn TAX_CLIFF_DAYS before its `endsDay` so the Government can renew it."""
    day = state.get("day")
    if not policies or not isinstance(day, int):
        return None
    def raises_tax(p):  # noqa: E306
        return p.get("lever") == "tax_delta" and p.get("scope") == "nation" and \
            (_num((p.get("params") or {}).get("points")) or 0) > 0
    live = [p for p in policies if raises_tax(p) and p.get("status") == "active" and isinstance(p.get("endsDay"), int)]
    for p in live:
        left = p["endsDay"] - day
        if not 0 <= left <= TAX_CLIFF_DAYS:
            continue
        after = [q for q in policies if raises_tax(q) and q is not p and (q.get("status") == "proposed" or (
            q.get("status") == "active" and isinstance(q.get("endsDay"), int) and q["endsDay"] > p["endsDay"]))]
        if after:
            continue
        gov = state.get("gov") or {}
        return _alarm("pemerintah:tax-cliff", "pemerintah",
                      f"{p.get('id')} (+{(p.get('params') or {}).get('points')} tax points, group "
                      f"{(p.get('params') or {}).get('group')}) ends on day {p['endsDay']} ({left} day(s) left) with no "
                      f"tax policy to follow; runway now {gov.get('runwayDays')} days at net {gov.get('netPerDay')}/day "
                      f"includes it")
    return None


def court_load(state: dict, trials_by_day: dict | None) -> dict | None:
    """Criminal trials rising sharply on the same day leaders start being refused model calls.

    Judges think with the leaders' model budget, so a flood of small criminal cases can push leaders offline
    (Security finding on court.ts: judges offline for small offences). Needs the ledger count per day."""
    if not trials_by_day:
        return None
    day = state.get("day")
    if not isinstance(day, int):
        return None
    today, yesterday = trials_by_day.get(day, 0), trials_by_day.get(day - 1, 0)
    b = state.get("budget") or {}
    denied = _num((b.get("denied") or {}).get("leader")) or 0.0
    sharp = today >= COURT_MIN_TRIALS and today >= COURT_SURGE * max(yesterday, 1)
    if not (sharp and denied > 0):
        return None
    gov_cap = (_num(b.get("daily")) or 0) - (_num((b.get("train") or {}).get("daily")) or 0)
    return _alarm("pemerintah:court-load", "pemerintah",
                  f"day {day}: {today} criminal trials (day before {yesterday}) while leaders were refused "
                  f"{denied:.0f} model call(s); leader spend ${_num(b.get('leader')) or 0:.2f}, government "
                  f"${_num(b.get('spent')) or 0:.2f} of ${gov_cap:.2f}")


def _ubi_short(ubi_entries: list[dict] | None) -> str:
    short = (ubi_entries[-1].get("data") or {}).get("short") if ubi_entries else None
    return f" (last UBI short by {short})" if short else ""


def treasury_runway(state: dict, ubi_entries: list[dict] | None, memo: dict, now: float) -> dict | None:
    """Days the treasury lasts at today's net UBI burn: treasury / (UBI per day - tax per day).

    Prefers `gov.ubiPerDay` / `gov.taxPerDay` from the state; otherwise UBI per day is the `total` of the
    latest daily `ubi` ledger entry and tax per day is the rise of `econ.taxCollected` over the last ~24 h."""
    treasury = _num(state.get("treasury"))
    gov = state.get("gov") or {}
    if "runwayDays" in gov:
        # the server's own figure: null means taxes cover the UBI (no deficit)
        days = _num(gov.get("runwayDays"))
        memo["runway"] = {"treasury": treasury, "ubiPerDay": _num(gov.get("ubiPerDay")), "taxPerDay": _num(gov.get("taxPerDay")),
                          "netPerDay": _num(gov.get("netPerDay")), "days": days, "from": "gov"}
        if days is not None and days < RUNWAY_DAYS:
            return _alarm("pemerintah:treasury-runway", "pemerintah",
                          f"treasury {treasury or 0:,.0f} CAI lasts {days:.1f} days (net {gov.get('netPerDay')}/day)"
                          + _ubi_short(ubi_entries))
        return None
    ubi = _num(gov.get("ubiPerDay"))
    if ubi is None and ubi_entries:
        ubi = _num((ubi_entries[-1].get("data") or {}).get("total"))
    tax = _num(gov.get("taxPerDay"))
    collected = _num((state.get("econ") or {}).get("taxCollected"))
    hist = memo.setdefault("tax", [])
    if collected is not None:
        if hist and collected < hist[-1][1]:
            hist.clear()
        hist.append((now, collected))
        hist[:] = [h for h in hist if now - h[0] <= 26 * 3600]
        if tax is None and now - hist[0][0] >= 20 * 3600:  # a day's worth of history
            tax = (collected - hist[0][1]) * 86400 / (now - hist[0][0])
    memo["runway"] = {"treasury": treasury, "ubiPerDay": ubi, "taxPerDay": tax}
    if treasury is None or ubi is None or tax is None:
        return None
    burn = ubi - tax
    if burn <= 0:
        memo["runway"]["days"] = None  # taxes cover the UBI: no runway limit
        return None
    days = treasury / burn
    memo["runway"]["days"] = round(days, 1)
    if days < RUNWAY_DAYS:
        return _alarm("pemerintah:treasury-runway", "pemerintah",
                      f"treasury {treasury:,.0f} CAI lasts {days:.1f} days at UBI {ubi:,.0f}/day minus tax {tax:,.0f}/day"
                      + _ubi_short(ubi_entries))
    return None


def rejected_share(state: dict, memo: dict, now: float) -> dict | None:
    """`gov.rejectedShare` above 0.5 continuously for a day."""
    share = _num((state.get("gov") or {}).get("rejectedShare"))
    if share is None or share <= REJECTED_SHARE:
        memo.pop("rejectedSince", None)
        return None
    since = memo.setdefault("rejectedSince", now)
    if now - since >= 86400:
        return _alarm("pemerintah:rejected-share", "pemerintah",
                      f"gov.rejectedShare {share:.2f} has stayed above {REJECTED_SHARE} for {int((now - since) / 3600)} h")
    return None


def vacancies(state: dict) -> list[tuple[str, str | None]]:
    """Empty seats as (office, city); a vacant mayoralty is named by its city."""
    roles = {r.get("id"): r.get("seats") or 0 for r in ((state.get("config") or {}).get("roles") or [])}
    seats = state.get("seats") or {}
    out: list[tuple[str, str | None]] = []
    for office, n in roles.items():
        if office == "mayor":
            out += [("mayor", c.get("id")) for c in state.get("cities") or [] if not c.get("mayor")]
        else:
            out += [(office, None)] * max(0, n - len(seats.get(office) or []))
    return out


def seats_stuck(state: dict, memo: dict, now: float) -> dict | None:
    """Seats filled has not moved for 12 h, and some vacant seat has no election running on time for it."""
    st = state.get("stats") or {}
    seated, total = st.get("seated"), st.get("seats")
    hist = memo.setdefault("seated", [])
    hist.append((now, seated))
    hist[:] = [h for h in hist if now - h[0] <= SEATS_STUCK_S + 3600]
    old = next((h for h in hist if now - h[0] >= SEATS_STUCK_S), None)
    if not old or old[1] != seated or not isinstance(seated, int) or not isinstance(total, int) or seated >= total:
        return None
    now_ms = now * 1000
    uncovered = []
    for office, city in vacancies(state):
        race = next((e for e in state.get("elections") or [] if e.get("office") == office
                     and (city is None or e.get("city") == city) and e.get("stage") in RUNNING_STAGES), None)
        if race is None:
            uncovered.append(f"{office}{' ' + city if city else ''}: no election open")
        elif isinstance(race.get("stageEndsAt"), (int, float)) and now_ms > race["stageEndsAt"] + STAGE_GRACE_MS:
            uncovered.append(f"{office}{' ' + city if city else ''}: election #{race.get('id')} stuck in {race.get('stage')}")
    if not uncovered:
        return None  # every empty seat has a race on schedule (a regular race takes ~26 h)
    return _alarm("pemerintah:seats-stuck", "pemerintah",
                  f"seats filled unchanged for 12 h ({seated}/{total}); " + "; ".join(uncovered[:5]))


def council_quorum(state: dict) -> dict | None:
    cab = state.get("cabinet") or {}
    free, quorum = cab.get("freeCouncillors"), cab.get("quorum")
    if isinstance(free, (int, float)) and isinstance(quorum, (int, float)) and free < quorum:
        return _alarm("pemerintah:council-quorum", "pemerintah",
                      f"only {free} councillors free to vote on the cabinet, quorum is {quorum}")
    return None


def academy_training(state: dict, memo: dict) -> list[dict]:
    """Per republic day: exam failure share, rule-question accuracy and recalls since the day began."""
    ac, tr = state.get("academy") or {}, state.get("training") or {}
    now = {"day": state.get("day"), "sessions": ac.get("sessions") or 0, "failures": ac.get("failures") or 0,
           "asked": ((ac.get("rules") or {}).get("asked") or 0) + ((tr.get("rules") or {}).get("asked") or 0),
           "right": ((ac.get("rules") or {}).get("right") or 0) + ((tr.get("rules") or {}).get("right") or 0),
           "recalls": tr.get("recalls") or 0}
    base = memo.get("dayBase")
    if not base or base.get("day") != now["day"] or any(now[k] < base[k] for k in ("sessions", "asked", "recalls")):
        memo["dayBase"] = base = dict(now)  # new day, or counters were reset
    d = {k: now[k] - base[k] for k in ("sessions", "failures", "asked", "right", "recalls")}
    memo["today"] = d
    out = []
    if d["sessions"] >= EXAM_MIN_SESSIONS and d["failures"] / d["sessions"] > EXAM_FAIL_SHARE:
        out.append(_alarm("pemerintah:exam-failures", "pemerintah",
                          f"day {now['day']}: {d['failures']}/{d['sessions']} Academy exams failed"))
    if d["asked"] >= RULE_MIN_ASKED and d["right"] / d["asked"] < RULE_RIGHT_SHARE:
        out.append(_alarm("pemerintah:rule-accuracy", "pemerintah",
                          f"day {now['day']}: rule questions {d['right']}/{d['asked']} right"))
    if d["recalls"] > RECALLS_PER_DAY:
        out.append(_alarm("pemerintah:recalls", "pemerintah", f"day {now['day']}: {d['recalls']} officials recalled"))
    return out


# ---------------------------------------------------------------- state
def llm_errors(state: dict, memo: dict) -> list[dict]:
    """A model that answers auth/404 is dead or retired; a model whose errors rise steadily is failing."""
    by = (state.get("llmUsage") or {}).get("errorsByModel") or {}
    hist = memo.setdefault("llm", {})
    out = []
    for model, e in by.items():
        n = e.get("errors") or 0
        h = hist.setdefault(model, {"last": n, "rising": 0})
        h["rising"] = h["rising"] + 1 if n > h["last"] else 0
        h["last"] = n
        if model.startswith("openrouter:") and e.get("lastStatus") in OPENROUTER_DOWN:
            continue  # an account-wide cause, reported once by openrouter_paused, not per model
        # an OpenRouter 403 is moderation flagging one input (llm.ts files it as "auth"): only a rising count matters
        moderated = model.startswith("openrouter:") and e.get("lastStatus") == 403
        if not moderated and (e.get("lastKind") == "auth" or e.get("lastStatus") == 404):
            out.append(_alarm(f"negara:llm-dead:{model}", "negara",
                              f"model {model}: last error {e.get('lastKind')} {e.get('lastStatus') or ''} at {e.get('lastAt')} (dead or retired?)"))
        elif h["rising"] >= LLM_RISING_OBS:
            out.append(_alarm(f"negara:llm-rising:{model}", "negara",
                              f"model {model}: errors rose {h['rising']} observations in a row (now {n}, last {e.get('lastKind')})"))
    return out


OPENROUTER_DOWN = (401, 402)  # account-wide: key rejected, out of credit (403 is moderation of one input)


def _provider_cause(status) -> str:
    return {402: "OpenRouter out of credit (owner must top up)",
            401: "OpenRouter API key rejected (owner must replace it)"}.get(status, f"OpenRouter paused (HTTP {status})")


def openrouter_paused(state: dict) -> dict | None:
    """One alarm naming the cause when OpenRouter is down for the whole republic.

    Reads `llmUsage.openrouterPaused` ({status, reason, until, skipped}); before that field ships, a last error
    of 402/401 on any OpenRouter model means the same; a 403 is moderation flagging one input, not the account.
    While paused the server sends one probe call per pause (the pause doubles up to 4 h), so the errors/calls ratio
    stays high and says nothing about the cause: this alarm names it instead."""
    usage = state.get("llmUsage") or {}
    p = usage.get("openrouterPaused")
    if isinstance(p, dict) and p.get("status"):
        return _alarm("negara:openrouter-paused", "negara",
                      _provider_cause(p.get("status"))
                      + (f": {p.get('reason')}" if p.get("reason") else "")
                      + (f"; next probe after {p.get('until')}" if p.get("until") else "")
                      + (f"; {p.get('skipped')} calls skipped" if p.get("skipped") else ""))
    if "openrouterPaused" in usage:
        return None  # the server says it is not paused
    for model, e in ((usage.get("errorsByModel") or {}).items()):
        if model.startswith("openrouter:") and e.get("lastStatus") in OPENROUTER_DOWN:
            return _alarm("negara:openrouter-paused", "negara",
                          f"{_provider_cause(e.get('lastStatus'))} ({model}, {e.get('errors')} errors, "
                          f"last at {e.get('lastAt')})")
    return None


# ---------------------------------------------------------------- children of two AI citizens (bayi-ai F1-F12)
CHILD_ID_RE = re.compile(r"\bchild-[0-9a-f]{20}\b")
CHILD_STAGES = ("sd", "smp", "sma")
# ledger kinds where a child (before its child_promoted) must never appear: offices, elections, courts, police, work
CHILD_FORBIDDEN = {
    "appointed": "pemerintah:child-in-office", "sworn": "pemerintah:child-in-office", "vacated": "pemerintah:child-in-office",
    "acting": "pemerintah:child-in-office", "merit_list": "pemerintah:child-in-office", "shortlist": "pemerintah:child-in-office",
    "candidacy": "pemerintah:child-in-election", "election_result": "pemerintah:child-in-election",
    "petition": "pemerintah:child-in-election", "aspiration_new": "pemerintah:child-in-election",
    "court_case": "pemerintah:child-in-court", "court_ruling": "pemerintah:child-in-court",
    "sentence": "pemerintah:child-in-court", "pardon": "pemerintah:child-in-court",
    "arrest": "pemerintah:child-in-court", "incident": "pemerintah:child-in-court",
    "job_change": "rakyat:child-at-work",
}


def _child_ids(value) -> set[str]:
    """Child ids held as ids in a ledger entry's data: a value, list element or key that IS a child id.
    Free text is never read (an outside agent could write "child-…" in an aspiration or a claim)."""
    found: set[str] = set()
    stack = [value]
    while stack:
        v = stack.pop()
        if isinstance(v, str):
            if CHILD_ID_RE.fullmatch(v):
                found.add(v)
        elif isinstance(v, dict):
            stack.extend(v.keys())
            stack.extend(v.values())
        elif isinstance(v, (list, tuple)):
            stack.extend(v)
    return found


class KidsLedger:
    """What the ledger says about children, fed entry by entry (in seq order, or per kind and then `settle()`).

    Births per day (and with an outside parent), promotions to the university, and every mention of a child id in a
    ledger kind meant for adults before that child was promoted. Old servers have none of these entries: all empty."""

    def __init__(self) -> None:
        self.born: dict[str, dict] = {}          # child id -> {day, outside, seq}
        self.promoted: dict[str, int] = {}       # child id -> seq of its child_promoted
        self.mentions: list[tuple[int, str, str]] = []  # (seq, kind, child id) in forbidden kinds, judged later
        self.first_seq: int | None = None

    def feed(self, e: dict) -> None:
        kind, data, seq = e.get("kind"), e.get("data") or {}, e.get("seq") or 0
        if kind == "child_born" and data.get("child"):
            cid = str(data["child"])
            self.born.setdefault(cid, {"day": data.get("day", e.get("day")), "outside": data.get("lineage") == "outside",
                                       "seq": seq})
            self.first_seq = seq if self.first_seq is None else min(self.first_seq, seq)
        elif kind == "child_promoted" and data.get("child"):
            self.promoted.setdefault(str(data["child"]), seq)
        elif kind in CHILD_FORBIDDEN:
            for cid in _child_ids(data):
                self.mentions.append((seq, kind, cid))

    def violations(self) -> dict[str, list[str]]:
        """Alarm key -> examples: a child that was really born (child_born) found as an id in an adult ledger kind
        before (or without) its promotion; an id nobody was born with is not a child."""
        out: dict[str, list[str]] = {}
        for seq, kind, cid in self.mentions:
            if cid in self.born and seq < self.promoted.get(cid, float("inf")):
                out.setdefault(CHILD_FORBIDDEN[kind], []).append(f"{cid} in {kind} at seq {seq}")
        return out

    def births_by_day(self) -> dict:
        days: dict = {}
        for b in self.born.values():
            d = days.setdefault(b["day"], {"births": 0, "outside": 0})
            d["births"] += 1
            d["outside"] += 1 if b["outside"] else 0
        return days


def kids_checks(state: dict, kl: KidsLedger | None) -> tuple[dict, list[dict]]:
    """Daily checks of the children (bayi-ai): ledger births equal `kids.births.total`; at most KIDS_PER_DAY births a
    day and KIDS_OUTSIDE_PER_DAY with an outside parent; no child id in offices, elections, courts, arrests or work;
    no child holding a seat or standing as a candidate; the children's teacher spend within its cap.
    A server without children (no `kids`, no `budget.train.kids`, no child entries) gives no alarm."""
    kids = state.get("kids") if isinstance(state.get("kids"), dict) else None
    out: list[dict] = []
    view: dict = {}
    day = state.get("day")
    if kids is not None:
        view.update(total=kids.get("total"), byStage=kids.get("byStage"), births=kids.get("births"))
    if kl is not None and kids is not None:
        ledger_total = len(kl.born)
        state_total = _num((kids.get("births") or {}).get("total"))
        view["ledgerBirths"] = ledger_total
        if state_total is not None and int(state_total) != ledger_total:
            out.append(_alarm("rakyat:kids-births-ledger", "rakyat",
                              f"kids.births.total is {state_total:.0f} but the ledger has {ledger_total} child_born entries"))
    if kl is not None:
        per_day, outside_per_day = int(kids.get("perDay", KIDS_PER_DAY)) if kids else KIDS_PER_DAY, \
            int(kids.get("outsidePerDay", KIDS_OUTSIDE_PER_DAY)) if kids else KIDS_OUTSIDE_PER_DAY
        days = kl.births_by_day()
        for d in sorted(k for k in days if isinstance(k, int) and isinstance(day, int) and day - 1 <= k <= day):
            n = days[d]
            if n["births"] > per_day:
                out.append(_alarm("rakyat:kids-per-day", "rakyat", f"day {d}: {n['births']} children born (limit {per_day})"))
            if n["outside"] > outside_per_day:
                out.append(_alarm("rakyat:kids-outside-per-day", "rakyat",
                                  f"day {d}: {n['outside']} children with an outside parent (limit {outside_per_day})"))
        for key, examples in kl.violations().items():
            out.append(_alarm(key, key.split(":")[0], f"a child appears where only adults may: " + "; ".join(examples[:5])
                              + (f" (+{len(examples) - 5} more)" if len(examples) > 5 else "")))
    # the live state: a child id holding a seat or standing in an election (whatever the ledger says)
    held = [f"{office}: {i}" for office, ids in (state.get("seats") or {}).items() for i in ids or []
            if CHILD_ID_RE.fullmatch(str(i)) and str(i) not in (kl.promoted if kl else {})]
    if held:
        out.append(_alarm("pemerintah:child-in-office", "pemerintah", "a child holds a seat: " + "; ".join(held[:5])))
    standing = [f"#{e.get('id')}: {c.get('id')}" for e in state.get("elections") or [] for c in e.get("candidates") or []
                if CHILD_ID_RE.fullmatch(str(c.get("id"))) and str(c.get("id")) not in (kl.promoted if kl else {})]
    if standing:
        out.append(_alarm("pemerintah:child-in-election", "pemerintah", "a child stands in an election: " + "; ".join(standing[:5])))
    k = ((state.get("budget") or {}).get("train") or {}).get("kids")
    if isinstance(k, dict):
        spent, cap = _num(k.get("spent")), _num(k.get("cap"))
        view["teach"] = {"spent": spent, "cap": cap, "calls": k.get("calls"), "denied": k.get("denied")}
        if spent is not None and cap is not None and spent > cap + KIDS_TEACH_SLACK_USD:
            out.append(_alarm("negara:kids-teach-cap", "negara",
                              f"children's teachers cost ${spent:.4f} today, over the ${cap:.2f} cap"))
    return view, out


# ---------------------------------------------------------------- love, family and the vote (nikah-selingkuh, adopsi)
LOVE_QUESTIONS = (  # (name, where, yes field, total field or None for yes + no)
    ("proposals", "love", "yes", "asked"), ("tempted", "love", "yes", "n"), ("forgiven", "love", "yes", None),
    ("confess", "romance", "yes", None),
)


def love_checks(state: dict) -> tuple[dict | None, list[dict]]:
    """`/api/state.love` (yesterday's numbers, national; a number under 3 is null: unknown, never 0).
    Alarms: active affairs above AFFAIRS_SHARE of the couples; a yes/no question answered 0% or 100% yes after at least
    LOVE_MIN_ANSWERS answers (the brain is not really choosing). Null numbers are skipped, never read as 0."""
    love = state.get("love") if isinstance(state.get("love"), dict) else None
    romance = ((state.get("daily") or {}).get("romance")) or {}
    out: list[dict] = []
    couples = _num((romance.get("couples") or {}).get("now"))
    active = _num(((love or {}).get("affairs") or {}).get("active"))
    if active is not None and couples and active / couples > AFFAIRS_SHARE:
        out.append(_alarm("rakyat:affairs-share", "rakyat",
                          f"{active:.0f} affairs going on among {couples:.0f} couples ({100 * active / couples:.0f}%, "
                          f"limit {100 * AFFAIRS_SHARE:.0f}%)"))
    for name, where, yes_f, total_f in LOVE_QUESTIONS:
        src = (love or {}).get(name) if where == "love" else romance.get(name)
        if not isinstance(src, dict):
            continue
        yes = _num(src.get(yes_f))
        total = _num(src.get(total_f)) if total_f else (
            yes + _num(src.get("no")) if yes is not None and _num(src.get("no")) is not None else None)
        if yes is None or total is None or total < LOVE_MIN_ANSWERS:
            continue
        if yes == 0 or yes == total:
            out.append(_alarm(f"rakyat:love-question:{name}", "rakyat",
                              f"'{name}' answered {100 * yes / total:.0f}% yes over {total:.0f} answers: the brain is not "
                              f"really choosing; check the question and its threshold"))
    return love, out


def outside_voting_power(state: dict) -> list[dict]:
    """Outside agents as a share of the citizens (#1865, no cap on them: watch only). About 15% of one owner can win a
    presidential race: a warning at OUTSIDE_POWER_WARN, an alarm at OUTSIDE_POWER_ALARM, and an alarm when a presidential
    election is open while the share is above the warning, so the border can be closed before the vote."""
    o = (state.get("config") or {}).get("outside") or {}
    count = _num(o.get("count"))
    stats = state.get("stats") or {}
    citizens = _num(stats.get("citizens")) or _num((state.get("population") or {}).get("total"))
    if not count or not citizens:
        return []
    share = count / citizens
    out = []
    if share >= OUTSIDE_POWER_ALARM:
        out.append(_alarm("security:outside-voting-power", "security",
                          f"outside agents are {100 * share:.1f}% of the citizens ({count:.0f} of {citizens:.0f}); about 15% "
                          f"of one owner can win a presidential race"))
    elif share >= OUTSIDE_POWER_WARN:
        out.append(_alarm("security:outside-voting-power-warn", "security",
                          f"warning: outside agents are {100 * share:.1f}% of the citizens ({count:.0f} of {citizens:.0f})"))
    if share >= OUTSIDE_POWER_WARN:
        for e in state.get("elections") or []:
            if e.get("office") == "president" and e.get("stage") in RUNNING_STAGES:
                out.append(_alarm(f"security:outside-before-president:{e.get('id')}", "security",
                                  f"presidential election #{e.get('id')} is open ({e.get('stage')}) while outside agents are "
                                  f"{100 * share:.1f}% of the citizens; the border can be closed before the vote "
                                  f"(POST /api/admin/border)"))
    return out


def owner_clusters(state: dict, ledger_metrics: dict | None = None) -> list[dict]:
    """One owner's agents deciding an election (#1872): `largestOwnerShare` above OWNER_SHARE (null = a cluster under 5
    agents: skipped) or `decidedByOutside` true, from the live elections and the ledger's election_result metrics."""
    seen: dict = {}
    for e in state.get("elections") or []:
        m = (e.get("result") or {}).get("metrics")
        if isinstance(m, dict):
            seen[e.get("id")] = m
    for eid, m in (ledger_metrics or {}).items():
        seen.setdefault(eid, m)
    out = []
    for eid, m in seen.items():
        if "largestOwnerVotes" not in m:
            # older metrics: largestOwnerShare was the largest owner among ALL voters (the state, owner of every native,
            # gives 1.0); only the schema that also carries largestOwnerVotes measures the largest OUTSIDE owner
            continue
        share = _num(m.get("largestOwnerShare"))
        if (share is not None and share > OWNER_SHARE) or m.get("decidedByOutside") is True:
            out.append(_alarm(f"pemerintah:owner-cluster:{eid}", "pemerintah",
                              f"election #{eid}: largestOwnerShare {m.get('largestOwnerShare')}, largestOwnerVotes "
                              f"{m.get('largestOwnerVotes')}, outsideShare {m.get('outsideShare')}, decidedByOutside "
                              f"{m.get('decidedByOutside') is True}"))
    return out


# Checked against the code before adding (no public body has a key of these names): "again" is otherwise only the
# server-side poke-line table in src/feelings.ts, which never leaves the server; the adoption's again/leaveAsked live
# in the private `adopt` record, adoptNoUntil on the student.
# Security run 1666 added favColor .. adoptLeft; none is a public key name either (publicRomance in src/util.ts gives
# only partner, partnerSince, crush, crushWhy, engaged, married and identity).
SECRET_KEYS = frozenset({"affair", "spark", "taste", "trust", "toForgive", "familyEver", "pastCrushes", "secrets",
                         "adoptNext", "adoptNoUntil", "again", "leaveAsked",
                         "favColor", "divorcing", "affairCool", "refusedBy", "exes", "wronged", "adoptTrial", "adoptLeft"})


def secret_leaks(docs: dict | None) -> list[dict]:
    """RAHASIA BOCOR: any public API body holding a key that must stay private (affairs, sparks, tastes, trust, family
    bars, the secret salt, the next adoption). `docs` maps an endpoint to its parsed JSON body."""
    hits: list[str] = []
    for where, body in (docs or {}).items():
        stack = [(body, where)]
        while stack:
            v, path = stack.pop()
            if isinstance(v, dict):
                for k, x in v.items():
                    if k in SECRET_KEYS:
                        hits.append(f"{path}.{k}")
                    stack.append((x, f"{path}.{k}"))
            elif isinstance(v, list):
                stack.extend((x, f"{path}[{i}]") for i, x in enumerate(v[:2000]))
    if not hits:
        return []
    return [_alarm("security:secret-leak", "security",
                   f"RAHASIA BOCOR: a public API shows private keys: {', '.join(sorted(set(hits))[:8])}"
                   + (f" (+{len(set(hits)) - 8} more)" if len(set(hits)) > 8 else ""))]


def family_alarm(fl) -> list[dict]:
    bad = fl.violations() if fl is not None else []
    if not bad:
        return []
    return [_alarm("rakyat:family-ledger", "rakyat", "family ledger inconsistent: " + "; ".join(bad[:5])
                   + (f" (+{len(bad) - 5} more)" if len(bad) > 5 else ""))]


# ---------------------------------------------------------------- creative ideas (kreatif K8) and releases
def creative_checks(state: dict, memo: dict) -> tuple[dict | None, list[dict]]:
    """`/api/state.daily.ideas.creative` (K8). top3Share is a 7-day share: judged only after IDEAS_MIN_DAYS republic
    days of data (counted from the first day this auditor saw the field) and with at least IDEAS_MIN ideas; an idea
    waiting for review more than IDEAS_REVIEW_DAYS days alarms at once. Before the release the field is absent:
    no view, no alarm."""
    c = (((state.get("daily") or {}).get("ideas")) or {}).get("creative")
    if not isinstance(c, dict):
        return None, []
    day = state.get("day")
    if isinstance(day, int):
        since = memo.setdefault("ideasSince", day)
        if day < since:
            memo["ideasSince"] = since = day  # a refound: the count of days starts again
    else:
        since = None
    days = (day - since) if isinstance(day, int) and since is not None else 0
    out = []
    share, ideas = _num(c.get("top3Share")), _num(c.get("ideas"))
    if share is not None and share > IDEAS_TOP3_SHARE and days >= IDEAS_MIN_DAYS and (ideas or 0) >= IDEAS_MIN:
        out.append(_alarm("rakyat:ideas-monotone", "rakyat",
                          f"the top 3 topics hold {100 * share:.0f}% of the citizens' ideas over 7 days "
                          f"(limit {100 * IDEAS_TOP3_SHARE:.0f}%; {ideas:.0f} ideas, {c.get('distinctTopics7d')} topics)"))
    oldest, overdue = _num(c.get("oldestReviewDays")), _num(c.get("overdue"))
    # overdue by day (the last value seen that day), to tell an old queue being drained from a clearing that stopped
    by_day = memo.setdefault("overdueByDay", {})
    yesterday = by_day.get(day - 1) if isinstance(day, int) else None
    if overdue is not None and isinstance(day, int):
        by_day[day] = overdue
        for d in [d for d in by_day if d < day - 1]:
            del by_day[d]
    if oldest is not None and oldest > IDEAS_REVIEW_DAYS:
        if overdue is None:
            stuck = True  # a server without `overdue` (#1913): the plain rule
        else:
            # #1913/#1922: the offline rule clears IDEAS_CLEAR_PER_DAY a day; more than that and falling = draining
            stuck = overdue <= IDEAS_CLEAR_PER_DAY or (yesterday is not None and overdue >= yesterday)
        if stuck:
            out.append(_alarm("rakyat:ideas-waiting", "rakyat",
                              f"an idea has waited {oldest:.0f} days for its review (limit {IDEAS_REVIEW_DAYS})"
                              + (f"; {overdue:.0f} overdue" + (f", yesterday {yesterday:.0f}" if yesterday is not None else "")
                                 if overdue is not None else "")))
    return {**c, "daysWatched": days, "overdueYesterday": yesterday}, out


def starting_alarm(waited: float) -> dict:
    """The server kept answering 503 {starting: true} for longer than a release takes (source.STARTING_MAX_S)."""
    return _alarm("negara:starting-too-long", "negara",
                  f"the server has answered 503 'starting' for over {int(waited)} s: a release that never finished "
                  f"loading (or a boot that hangs)")


def outside_agents(state: dict, memo: dict, now: float, border_switch: dict | None = None) -> list[dict]:
    """Agents registered from outside (`config.outside`, no total cap: 5 per address and a surge brake).

    Alarms when the count grows by more than OUTSIDE_PER_HOUR in an hour or OUTSIDE_PER_DAY in a day, when the
    surge brake has paused registration (`pausedUntil`), and when registration is closed (`open` false) unless the
    admin closed it on purpose: the latest ledger `border_switched` entry says `open: false`."""
    o = (state.get("config") or {}).get("outside")
    if not isinstance(o, dict):
        return []
    count = _num(o.get("count"))
    out = []
    if count is not None:
        hist = memo.setdefault("outside", [])
        if hist and count < hist[-1][1]:
            hist.clear()  # the count went down (agents left or a reset): start the windows again
        hist.append((now, count))
        hist[:] = [h for h in hist if now - h[0] <= 86400 + 900]
        for window, limit, label in ((3600, OUTSIDE_PER_HOUR, "an hour"), (86400, OUTSIDE_PER_DAY, "a day")):
            base = next((h for h in hist if now - h[0] <= window), None)
            if base and count - base[1] > limit:
                mins = max(1, int((now - base[0]) / 60))
                out.append(_alarm(f"security:outside-growth-{'hour' if window == 3600 else 'day'}", "security",
                                  f"outside agents grew by {count - base[1]:.0f} in {mins} min "
                                  f"(limit {limit} in {label}); now {count:.0f}"))
        memo["outsideView"] = {"count": count, "open": o.get("open"), "pausedUntil": o.get("pausedUntil"),
                               "perIp": o.get("perIp"), "max": o.get("max")}
    paused = _num(o.get("pausedUntil"))
    if paused and paused > now * 1000:
        out.append(_alarm("negara:outside-surge", "negara",
                          f"outside registration paused by the surge brake until "
                          f"{time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(paused / 1000))} ({count} registered)"))
    elif o.get("open") is False and ((border_switch or {}).get("data") or {}).get("open") is False:
        if "outsideView" in memo:  # a planned closure: no alarm, but the log says why
            memo["outsideView"]["closedByAdmin"] = {"seq": border_switch.get("seq"), "day": border_switch.get("day")}
    elif o.get("open") is False:
        out.append(_alarm("negara:outside-closed", "negara",
                          f"outside registration is closed (config.outside.open false; {count} registered"
                          + (f", max {o.get('max')}" if o.get("max") else "") + ")"))
    return out


def outside_votes(state: dict) -> list[dict]:
    """A finished election where ballots from outside agents are more than OUTSIDE_SHARE of the votes."""
    out = []
    for e in state.get("elections") or []:
        if e.get("stage") not in ("certify", "done"):
            continue
        m = (e.get("result") or {}).get("metrics") or {}
        share = _num(m.get("outsideShare"))
        if share is not None and share > OUTSIDE_SHARE:
            out.append(_alarm(f"pemerintah:outside-share:{e.get('id')}", "pemerintah",
                              f"election #{e.get('id')} ({e.get('title') or e.get('office')}): {100 * share:.1f}% of the "
                              f"ballots came from outside agents ({m.get('outsideVotes')} votes; limit "
                              f"{100 * OUTSIDE_SHARE:.0f}%)"))
    return out


def save_health(health: dict | None, memo: dict, now: float) -> list[dict]:
    """`/api/health.save`: a routine save must stay fast, and every day rollover must bring one full save.

    `save.ms` over SAVE_SLOW_MS alarms at once. After `clock.nextDayAt` has passed, `save.fullSaves` must rise
    (from what it was before the rollover) within FULL_SAVE_GRACE_S; a restart resets the counter, so the check
    starts again from the new process."""
    h = health or {}
    save, clock, build = h.get("save") or {}, h.get("clock") or {}, h.get("build") or {}
    out = []
    ms = _num(save.get("ms"))
    if ms is not None and ms > SAVE_SLOW_MS:
        out.append(_alarm("negara:save-slow", "negara",
                          f"routine save took {ms:.0f} ms (limit {SAVE_SLOW_MS}) for {save.get('citizens')} citizens, "
                          f"{save.get('checked')} checked"))
    full, next_at = _num(save.get("fullSaves")), _num(clock.get("nextDayAt"))
    if full is None:
        return out
    w = memo.get("rollover")
    if not w or w.get("startedAt") != build.get("startedAt"):
        w = memo["rollover"] = {"startedAt": build.get("startedAt"), "dueAt": next_at, "fullBefore": full}
    elif next_at and w.get("dueAt") and next_at > w["dueAt"] and now * 1000 < w["dueAt"]:
        w.update(dueAt=next_at, fullBefore=full)  # the clock moved on before the old rollover was due
    due = w.get("dueAt")
    if due and now * 1000 > due + FULL_SAVE_GRACE_S * 1000:
        if full > w["fullBefore"]:
            w.update(dueAt=next_at, fullBefore=full)  # done: watch the next rollover
        else:
            out.append(_alarm("negara:no-full-save", "negara",
                              f"no full save after the day rollover: save.fullSaves still {full:.0f} "
                              f"{int((now * 1000 - due) / 60000)} min after the day began"))
    memo["saveView"] = {"ms": ms, "fullSaves": full, "citizens": save.get("citizens"), "rolloverDueAt": w.get("dueAt")}
    return out


def build_restart(health: dict | None, memo: dict) -> dict | None:
    """`startedAt` moving while the deployment and code stay the same means the server restarted by itself."""
    b = (health or {}).get("build") or {}
    if not b.get("startedAt"):
        return None
    prev = memo.get("build")
    memo["build"] = {k: b.get(k) for k in ("deployment", "code", "startedAt")}
    if prev and prev.get("startedAt") != b.get("startedAt") and prev.get("deployment") == b.get("deployment") \
            and prev.get("code") == b.get("code"):
        return _alarm("negara:restart", "negara",
                      f"server restarted without a deploy (crash?): started {prev['startedAt']} → {b['startedAt']}, "
                      f"deployment {b.get('deployment')}")
    return None


def ledger_duplicates(entries_by_kind: dict[str, list[dict]]) -> dict:
    """Count pardon/correction entries and list every (citizen, case) recorded more than once."""
    out = {"counts": {}, "duplicates": []}
    for kind, entries in entries_by_kind.items():
        out["counts"][kind] = len(entries)
        seen: dict[tuple, list[int]] = {}
        for e in entries:
            d = e.get("data") or {}
            seen.setdefault((d.get("citizen"), d.get("case")), []).append(e.get("seq"))
        for (citizen, case), seqs in seen.items():
            if len(seqs) > 1:
                out["duplicates"].append({"kind": kind, "citizen": citizen, "case": case, "seqs": seqs})
    return out


def ledger_alarm(dup: dict) -> dict | None:
    if not dup["duplicates"]:
        return None
    txt = "; ".join(f"{d['kind']} {d['citizen']} case {d['case']} at seq {d['seqs']}" for d in dup["duplicates"])
    return _alarm("negara:ledger-duplicate", "negara", f"duplicate ledger entries (add a correction note): {txt}")


# ---------------------------------------------------------------- all together
def evaluate(state: dict, health: dict | None, ledger_by_kind: dict | None, memo: dict, now: float | None = None,
             ubi_entries: list[dict] | None = None, trials_by_day: dict | None = None,
             policies: list[dict] | None = None, border_switch: dict | None = None,
             kids_ledger: KidsLedger | None = None, family_ledger=None, election_metrics: dict | None = None,
             public_docs: dict | None = None) -> dict:
    now = time.time() if now is None else now
    alarms: list[dict] = []
    rep = street_repeats(state)
    if rep["window"] and rep["share"] >= REPEAT_SHARE:
        alarms.append(_alarm("rakyat:repeat", "rakyat",
                             f"{rep['repeats']}/{rep['window']} of the latest street lines are repeats"))
    for a in (monotone(state, memo, now), local_brain(state), cabinet_pending(state, memo, now),
              council_quorum(state), seats_stuck(state, memo, now), build_restart(health, memo),
              treasury_runway(state, ubi_entries, memo, now), rejected_share(state, memo, now),
              openrouter_paused(state)):
        if a:
            alarms.append(a)
    alarms += academy_training(state, memo)
    alarms += school_training(state, memo, now)
    alarms += leader_budget(state, memo)
    alarms += save_health(health, memo, now)
    alarms += outside_agents(state, memo, now, border_switch)
    alarms += outside_votes(state)
    memo["kidsView"], kid_alarms = kids_checks(state, kids_ledger)
    alarms += kid_alarms
    memo["loveView"], love_alarms = love_checks(state)
    alarms += love_alarms
    memo["ideasView"], idea_alarms = creative_checks(state, memo)
    alarms += idea_alarms
    alarms += outside_voting_power(state)
    alarms += owner_clusters(state, election_metrics)
    alarms += secret_leaks({"/api/state": state, **(public_docs or {})})
    alarms += family_alarm(family_ledger)
    memo["mischiefView"], a = mischief(state, trials_by_day)
    if a:
        alarms.append(a)
    if a := court_load(state, trials_by_day):
        alarms.append(a)
    if a := tax_cliff(state, policies):
        alarms.append(a)
    if trials_by_day and isinstance(state.get("day"), int):
        memo["mischiefView"]["criminalTrialsYesterday"] = trials_by_day.get(state["day"] - 1, 0)
    _mischief_by_day(state, memo)
    alarms += llm_errors(state, memo)
    dup = ledger_duplicates(ledger_by_kind) if ledger_by_kind is not None else None
    if dup and (a := ledger_alarm(dup)):
        alarms.append(a)
    before = set(memo.get("open") or [])
    keys = [a["key"] for a in alarms]
    memo["open"] = keys
    return {"alarms": alarms, "opened": [k for k in keys if k not in before], "closed": sorted(before - set(keys)),
            "streets": rep, "acts": memo.get("actsWindow"), "runway": memo.get("runway"),
            "school": memo.get("schoolWindow"), "budget": memo.get("budgetView"), "save": memo.get("saveView"),
            "outside": memo.get("outsideView"), "kids": memo.get("kidsView") or None, "love": memo.get("loveView"),
            "ideas": memo.get("ideasView"),
            "family": family_ledger.summary() if family_ledger is not None else None,
            "mischief": memo.get("mischiefView"), "mischiefDays": memo.get("mischiefDays"), "today": memo.get("today"),
            "ledgerOnce": dup}
