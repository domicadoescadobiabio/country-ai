"""Watch a running republic for a fixed time and keep an hourly audit trail.

Every `interval` seconds it records one observation (JSON Lines) with:
  * the public state's headline numbers and the census hour,
  * every invariant from invariants.py,
  * an incremental, independent verification of the ledger hash chain,
  * a recount of every election that finished since the last observation,
  * the server's own verdict on its ledger (to compare with ours),
  * response time and any error reaching the server.
At the end (or at any time) report.py turns the file into a readable report.
"""
from __future__ import annotations

import json
import os
import signal
import time
from dataclasses import dataclass, field

from .canon import GENESIS, entry_hash
from .invariants import run_all
from .recount import recount
from .source import ApiSource, ServerStarting
from . import watch
from .family import FamilyLedger


@dataclass
class ChainCursor:
    """Keeps the chain check incremental: only new entries are downloaded each hour."""
    after: int = 0
    prev: str = GENESIS
    checked: int = 0
    broken: dict | None = None
    kinds: dict = field(default_factory=dict)
    kids: watch.KidsLedger = field(default_factory=watch.KidsLedger)  # children seen in the ledger (bayi-ai)
    family: FamilyLedger = field(default_factory=FamilyLedger)        # marriage, divorce, adoption, births
    election_metrics: dict = field(default_factory=dict)              # election id -> election_result metrics

    def advance(self, src: ApiSource) -> dict:
        new = 0
        for e in src.ledger(after=self.after):
            self.kids.feed(e)
            self.family.feed(e)
            if e.get("kind") == "election_result" and isinstance((e.get("data") or {}).get("metrics"), dict):
                self.election_metrics[(e.get("data") or {}).get("election")] = e["data"]["metrics"]
            if self.broken is None:
                if e.get("seq") != self.after + 1:
                    self.broken = {"seq": e.get("seq"), "reason": f"gap after {self.after}"}
                elif e.get("prev") != self.prev or entry_hash(self.prev, e) != e.get("hash"):
                    self.broken = {"seq": e.get("seq"), "reason": "hash mismatch"}
            self.after, self.prev = e["seq"], e.get("hash", "")
            self.checked += 1
            new += 1
            self.kinds[e.get("kind", "?")] = self.kinds.get(e.get("kind", "?"), 0) + 1
        return {"ok": self.broken is None, "checked": self.checked, "new": new, "head": self.prev, "broken": self.broken}


def observe(src: ApiSource, cursor: ChainCursor, recounted: set[int], memo: dict | None = None) -> dict:
    memo = {} if memo is None else memo
    t0 = time.time()
    obs: dict = {"ts": int(t0 * 1000)}
    src.starting_waited = 0.0  # 503 {starting: true} waits of this round (a release in progress)
    try:
        st = src.state()
        obs["latencyMs"] = int((time.time() - t0) * 1000)
    except ServerStarting as exc:
        # still "starting" after 5 minutes: not a release any more, an alarm
        obs["error"] = f"state unreachable: {exc}"
        a = watch.starting_alarm(src.starting_waited)
        before = set(memo.get("open") or [])
        memo["open"] = sorted(before | {a["key"]})
        obs["watch"] = {"alarms": [a], "opened": [] if a["key"] in before else [a["key"]], "closed": []}
        return obs
    except Exception as exc:
        obs["error"] = f"state unreachable: {exc}"
        return obs
    obs["day"] = st.get("day")
    obs["paused"] = st.get("paused")
    obs["stats"] = st.get("stats")
    obs["seats"] = {k: len(v or []) for k, v in (st.get("seats") or {}).items()}
    obs["holders"] = st.get("seats")
    obs["treasury"] = st.get("treasury")
    obs["policy"] = st.get("policy")
    obs["llm"] = st.get("llmUsage")
    obs["engine"] = (st.get("config") or {}).get("engineLabel")
    citizens = st.get("citizens") or []
    obs["status"] = {k: sum(1 for a in citizens if a.get("status") == k) for k in ("free", "detained", "jailed", "left")}
    obs["factions"] = {k: sum(1 for a in citizens if (a.get("faction") or "civilian") == k) for k in ("civilian", "underworld")}
    obs["offices"] = {a["id"]: a.get("office") for a in citizens if a.get("office")}
    # decisions since the last observation from the full log (the state keeps only the last 120)
    new_decisions = st.get("decisions") or []
    try:
        new_decisions = list(src.decisions(after=memo.get("decisionsAfter", 0)))
        if new_decisions:
            memo["decisionsAfter"] = new_decisions[-1]["id"]
    except (LookupError, ConnectionError, KeyError) as exc:
        obs["decisionsError"] = str(exc)
    obs["engines"] = {}
    for d in new_decisions:
        eng = d.get("engine") or "?"
        obs["engines"][eng] = obs["engines"].get(eng, 0) + 1
    obs["recentDecisions"] = [
        {k: d.get(k) for k in ("id", "day", "agentId", "role", "type", "title", "chosen", "reason", "engine", "outcome")}
        for d in new_decisions[-12:]
    ]
    try:
        full = src.state_with_holders()  # the state lists only notable citizens; add the seat holders it omits
    except Exception as exc:
        obs["holdersError"] = str(exc)
        full = st
    obs["invariants"] = run_all(full)
    if full.get("_unverifiedHolders"):
        obs["unverifiedHolders"] = full["_unverifiedHolders"]  # skipped by the holder check: lookup kept failing
    health = None
    try:
        health = src.health()
        obs["build"] = health.get("build")
        obs["mem"] = health.get("mem")  # heapUsedMB / rssMB, kept so the last values before an outage are on file
    except Exception as exc:
        obs["healthError"] = str(exc)
    by_kind = None
    try:
        by_kind = {k: list(src.ledger_kind(k)) for k in watch.EXPECTED_ONCE}
    except Exception as exc:
        obs["ledgerKindError"] = str(exc)
    ubi = None
    try:
        ubi = list(src.ledger_kind("ubi", after=memo.get("ubiAfter", 0)))[-1:] or memo.get("ubiLast")
        if ubi:
            memo["ubiAfter"], memo["ubiLast"] = ubi[-1]["seq"], ubi
    except Exception as exc:
        obs["ledgerUbiError"] = str(exc)
    trials = None
    try:
        new_cases = list(src.ledger_kind("court_case", after=memo.get("casesAfter", 0)))
        if new_cases:
            memo["casesAfter"] = new_cases[-1]["seq"]
        counts = memo.setdefault("trialsByDay", {})
        for d, n in watch.criminal_trials_by_day(new_cases).items():
            counts[d] = counts.get(d, 0) + n
        trials = counts
    except Exception as exc:
        obs["ledgerCasesError"] = str(exc)
    policies = None
    try:
        policies = src.policies()
    except Exception as exc:
        obs["policiesError"] = str(exc)
    try:  # the admin's latest border switch: a planned closure is not an alarm
        switches = list(src.ledger_kind("border_switched", after=memo.get("switchAfter", 0)))
        if switches:
            memo["switchAfter"], memo["borderSwitch"] = switches[-1]["seq"], switches[-1]
    except Exception as exc:
        obs["borderSwitchError"] = str(exc)
    try:  # the chain first: it also feeds the children's ledger checks of this observation
        obs["chain"] = cursor.advance(src)
        obs["serverChain"] = src.server_verify()
    except Exception as exc:
        obs["chainError"] = str(exc)
    try:
        docs = src.public_docs(st, cursor.family if "chainError" not in obs else None)
    except Exception as exc:
        docs = None
        obs["publicDocsError"] = str(exc)
    chain_ok = "chainError" not in obs
    obs["watch"] = watch.evaluate(st, health, by_kind, memo, ubi_entries=ubi, trials_by_day=trials, policies=policies,
                                  border_switch=memo.get("borderSwitch"),
                                  kids_ledger=cursor.kids if chain_ok else None,
                                  family_ledger=cursor.family if chain_ok else None,
                                  election_metrics=cursor.election_metrics, public_docs=docs)
    obs["kids"] = st.get("kids")  # children by stage and births (absent on servers before bayi-ai)
    try:
        census = src.get("/api/census") or {}
        obs["census"] = (census.get("hours") or [])[-1:] or None  # moneySupply/debt include the children's wallets
        obs["stepErrors"] = census.get("stepErrors")
        obs["lastStepError"] = census.get("lastStepError")
    except Exception as exc:
        obs["census"] = None
        obs["censusError"] = str(exc)
    obs["recounts"] = []
    for e in st.get("elections") or []:
        if e.get("stage") in ("certify", "done") and e.get("id") not in recounted:
            body = src.election(e["id"])
            r = recount(body) if body else None
            if r:
                recounted.add(e["id"])
                obs["recounts"].append(r.as_dict())
    obs["elections"] = [{k: e.get(k) for k in ("id", "office", "city", "kind", "stage", "voted", "electorate")} for e in st.get("elections") or []]
    if src.starting_waited:
        obs["startingWaitS"] = round(src.starting_waited, 1)  # waited out a server being replaced: not an outage
    return obs


def run(base: str, out: str, hours: float, interval: float) -> int:
    src = ApiSource(base)
    cursor, recounted, memo = ChainCursor(), set(), {}
    end = time.time() + hours * 3600
    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    n = 0
    while not stop["now"]:
        obs = observe(src, cursor, recounted, memo)
        with open(out, "a", encoding="utf-8") as f:
            f.write(json.dumps(obs, ensure_ascii=False) + "\n")
        n += 1
        bad = [k for k, v in (obs.get("invariants") or {}).get("checks", {}).items() if v]
        print(f"[{time.strftime('%H:%M:%S')}] obs {n}: day {obs.get('day')} "
              f"chain {'ok' if (obs.get('chain') or {}).get('ok') else 'BROKEN/?'} "
              f"({(obs.get('chain') or {}).get('checked')}) invariants {'ok' if not bad else bad} "
              f"recounts {len(obs.get('recounts') or [])}", flush=True)
        w = obs.get("watch") or {}
        by_key = {a["key"]: a for a in w.get("alarms") or []}
        for k in w.get("opened") or []:  # transitions only: an alarm that stays open is not repeated
            print(f"  ALARM {by_key[k]['box']}: {by_key[k]['text']}", flush=True)
        for k in w.get("closed") or []:
            print(f"  resolved: {k}", flush=True)
        if time.time() >= end:
            break
        time.sleep(max(1.0, min(interval, end - time.time())))
    return n
