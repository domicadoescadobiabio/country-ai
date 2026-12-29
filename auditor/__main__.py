"""Command line for the independent auditor.

    python -m auditor verify    URL|country.db        recompute the ledger hash chain
    python -m auditor recount   URL [--election N]    recount finished elections from anonymised ballots
    python -m auditor check     URL                   run the constitutional invariants once
    python -m auditor watch     URL                   evaluate the alarm rules once
    python -m auditor monitor   URL --hours 24 --interval 3600 --out audit/run.jsonl
    python -m auditor report    audit/run.jsonl --url URL --out audit/REPORT.md

Standard library only; it reads public endpoints and never needs the admin token.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

from . import invariants, monitor, recount, report, watch
from .family import KINDS, RESETS, FamilyLedger
from .ledger import summarise, verify_chain
from .source import ApiSource, open_source

DEFAULT_URL = os.environ.get("COUNTRY_URL", "http://localhost:8080")


def cmd_verify(a) -> int:
    src = open_source(a.target)
    entries = list(src.ledger())
    rep = verify_chain(entries)
    out = rep.as_dict()
    if a.summary:
        out["summary"] = summarise(entries)
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0 if rep.ok else 2


def cmd_recount(a) -> int:
    src = ApiSource(a.url)
    if a.election:
        body = src.election(a.election)
        rs = [recount.recount(body)] if body else []
        rs = [r for r in rs if r]
    else:
        rs = recount.recount_all(src)
    print(json.dumps([r.as_dict() for r in rs], indent=2, ensure_ascii=False))
    return 0 if all(r.ok for r in rs) else 2


def cmd_check(a) -> int:
    st = ApiSource(a.url).state_with_holders()
    res = invariants.run_all(st)
    if st.get("_unverifiedHolders"):
        res["unverifiedHolders"] = st["_unverifiedHolders"]  # not checked: /api/citizens/<id> kept failing
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0 if res["ok"] else 2


def kids_ledger(src: ApiSource) -> "watch.KidsLedger":
    """The children's ledger without downloading everything: births and promotions, then the adult-only kinds only
    from the first birth on (no child id can appear before a child exists). Nothing at all on older servers."""
    kl = watch.KidsLedger()
    for k in ("child_born", "child_promoted"):
        for e in src.ledger_kind(k):
            kl.feed(e)
    if kl.first_seq is not None:
        for k in sorted(set(watch.CHILD_FORBIDDEN)):
            for e in src.ledger_kind(k, after=kl.first_seq - 1):
                kl.feed(e)
    return kl


def family_ledger(src: ApiSource) -> FamilyLedger:
    """The family kinds and the resets (genesis, refounded) read per kind, then fed together in seq order, so a reset
    empties what came before it in the one-off run too (#1899)."""
    fam = FamilyLedger()
    for e in sorted((e for k in (*KINDS, *RESETS) for e in src.ledger_kind(k)), key=lambda e: e.get("seq") or 0):
        fam.feed(e)
    return fam


def cmd_watch(a) -> int:
    src = ApiSource(a.url)
    by_kind = {k: list(src.ledger_kind(k)) for k in watch.EXPECTED_ONCE}
    ubi = list(src.ledger_kind("ubi"))[-1:]
    trials = watch.criminal_trials_by_day(list(src.ledger_kind("court_case")))
    switch = (list(src.ledger_kind("border_switched")) or [None])[-1]
    fam = family_ledger(src)
    metrics = {(e.get("data") or {}).get("election"): e["data"]["metrics"] for e in src.ledger_kind("election_result")
               if isinstance((e.get("data") or {}).get("metrics"), dict)}
    st = src.state()
    res = watch.evaluate(st, src.health(), by_kind, {}, ubi_entries=ubi, trials_by_day=trials,
                         policies=src.policies(), border_switch=switch, kids_ledger=kids_ledger(src),
                         family_ledger=fam, election_metrics=metrics, public_docs=src.public_docs(st, fam))
    res.pop("opened", None), res.pop("closed", None)
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0 if not res["alarms"] else 2


def cmd_monitor(a) -> int:
    n = monitor.run(a.url, a.out, a.hours, a.interval)
    print(f"done: {n} observations in {a.out}")
    return 0


def cmd_report(a) -> int:
    obs = report.load(a.log)
    ledger, names = None, {}
    if a.url:
        src = ApiSource(a.url)
        ledger = list(src.ledger())
        names = {c["id"]: c["name"] for c in (src.state().get("citizens") or [])}
    md = report.build(obs, ledger, names)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(md)
        print(f"wrote {a.out}")
    else:
        sys.stdout.write(md)
    return 0


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):  # Windows consoles default to a legacy code page
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    p = argparse.ArgumentParser(prog="auditor", description="Independent auditor for ITERA NATION")
    sub = p.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("verify", help="recompute the ledger hash chain")
    v.add_argument("target", nargs="?", default=DEFAULT_URL, help="server URL or path to country.db")
    v.add_argument("--summary", action="store_true", help="also summarise what the ledger records")
    v.set_defaults(fn=cmd_verify)
    r = sub.add_parser("recount", help="recount finished elections")
    r.add_argument("url", nargs="?", default=DEFAULT_URL)
    r.add_argument("--election", type=int)
    r.set_defaults(fn=cmd_recount)
    c = sub.add_parser("check", help="run the invariants once")
    c.add_argument("url", nargs="?", default=DEFAULT_URL)
    c.set_defaults(fn=cmd_check)
    wt = sub.add_parser("watch", help="evaluate the alarm rules once (street repeats, runner, ledger duplicates, ...)")
    wt.add_argument("url", nargs="?", default=DEFAULT_URL)
    wt.set_defaults(fn=cmd_watch)
    m = sub.add_parser("monitor", help="observe the republic for a period")
    m.add_argument("url", nargs="?", default=DEFAULT_URL)
    m.add_argument("--hours", type=float, default=24.0)
    m.add_argument("--interval", type=float, default=3600.0, help="seconds between observations")
    m.add_argument("--out", default="audit/run.jsonl")
    m.set_defaults(fn=cmd_monitor)
    rp = sub.add_parser("report", help="write a Markdown report from a monitor log")
    rp.add_argument("log")
    rp.add_argument("--url", help="also verify and summarise the full ledger from this server")
    rp.add_argument("--out")
    rp.set_defaults(fn=cmd_report)
    a = p.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
