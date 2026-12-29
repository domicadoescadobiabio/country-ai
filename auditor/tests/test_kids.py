"""Children of two AI citizens (bayi-ai F1-F12): no false alarms from the new fields, the daily checks, and an old
server that has none of them."""
import unittest

from auditor import invariants, report, watch
from auditor import __main__ as cli
from auditor.ledger import summarise, verify_chain
from auditor.canon import GENESIS, entry_hash
from auditor.recount import recount
from auditor.canon import ballots_digest

KID = "child-" + "a" * 20
KID2 = "child-" + "b" * 20


def born(seq, child, day, outside=False):
    data = {"child": child, "name": "Ayu", "parents": ["p1", "p2"], "day": day, "city": "neura",
            "grant": {"p1": 150, "p2": 150}, "seed": child}
    if outside:
        data["lineage"] = "outside"
    return {"seq": seq, "day": day, "kind": "child_born", "actor": "state", "data": data}


def promoted(seq, child, day):
    return {"seq": seq, "day": day, "kind": "child_promoted", "actor": "state", "data": {"child": child, "day": day}}


def state(day=60, total=1, seats=None, candidates=None, kids=True, teach=None):
    st = {"day": day, "seats": seats or {"council": ["c1"]},
          "elections": [{"id": 90, "stage": "campaign", "candidates": candidates or [{"id": "c9"}]}],
          "budget": {"train": {}}}
    if kids:
        st["kids"] = {"total": total, "byStage": {"sd": total, "smp": 0, "sma": 0}, "births": {"total": total, "today": 0}, "measure": {}}
    if teach is not None:
        st["budget"]["train"]["kids"] = teach
    return st


def ledger(*entries):
    kl = watch.KidsLedger()
    for e in entries:
        kl.feed(e)
    return kl


def keys(alarms):
    return sorted(a["key"] for a in alarms)


class OldServerTest(unittest.TestCase):
    """A server from before bayi-ai: no kids, no budget.train.kids, no child entries, no census children."""

    def old(self):
        return {"day": 40, "seats": {"council": ["c1"]}, "elections": [], "budget": {"train": {"spent": 1}},
                "citizens": [{"id": "c1", "name": "C", "office": "council", "status": "free", "wallet": 10}]}

    def test_no_alarm_and_no_crash(self):
        view, alarms = watch.kids_checks(self.old(), watch.KidsLedger())
        self.assertEqual((view, alarms), ({}, []))
        res = watch.evaluate(self.old(), None, None, {}, kids_ledger=watch.KidsLedger())
        self.assertEqual(res["alarms"], [])
        self.assertIsNone(res["kids"])
        self.assertTrue(invariants.run_all(self.old())["ok"])

    def test_report_without_children(self):
        obs = [{"ts": 0, "stats": {}, "treasury": 1, "census": [{"moneySupply": 5, "debt": 0}]},
               {"ts": 3_600_000, "stats": {}, "treasury": 1, "census": [{"moneySupply": 5, "debt": 0}]}]
        md = report.build(obs, [], {})
        self.assertNotIn("Children", md)

    def test_kids_ledger_skips_the_adult_kinds_when_nobody_was_born(self):
        asked = []

        class Src:
            def ledger_kind(self, kind, after=0):
                asked.append(kind)
                return []
        kl = cli.kids_ledger(Src())
        self.assertEqual(asked, ["child_born", "child_promoted"])
        self.assertEqual(kl.born, {})


class BirthsTest(unittest.TestCase):
    def test_ledger_births_equal_the_state_total(self):
        kl = ledger(born(1, KID, 60), born(2, KID2, 60))
        self.assertEqual(watch.kids_checks(state(total=2), kl)[1], [])
        self.assertEqual(keys(watch.kids_checks(state(total=3), kl)[1]), ["rakyat:kids-births-ledger"])

    def test_a_replayed_entry_counts_once(self):
        kl = ledger(born(1, KID, 60), born(2, KID, 60))
        self.assertEqual(watch.kids_checks(state(total=1), kl)[1], [])

    def test_births_per_day_and_outside(self):
        many = [born(i, f"child-{i:020x}", 60) for i in range(1, 22)]                # 21 on day 60
        self.assertEqual(keys(watch.kids_checks(state(total=21), ledger(*many))[1]), ["rakyat:kids-per-day"])
        outside = [born(i, f"child-{i:020x}", 60, outside=True) for i in range(1, 7)]  # 6 with an outside parent
        self.assertEqual(keys(watch.kids_checks(state(total=6), ledger(*outside))[1]), ["rakyat:kids-outside-per-day"])
        old = [born(i, f"child-{i:020x}", 50) for i in range(1, 22)]                 # 21 but ten days ago: not today's check
        self.assertEqual(watch.kids_checks(state(total=21), ledger(*old))[1], [])


class ChildIdsTest(unittest.TestCase):
    def test_a_child_in_an_adult_kind_before_its_promotion(self):
        arrest = {"seq": 5, "kind": "arrest", "data": {"perps": [KID], "case": 9}}
        kl = ledger(born(1, KID, 60), arrest)
        self.assertEqual(keys(watch.kids_checks(state(), kl)[1]), ["pemerintah:child-in-court"])

    def test_after_the_promotion_it_is_an_adult(self):
        job = {"seq": 9, "kind": "job_change", "data": {"agent": KID, "to": "barista"}}
        kl = ledger(born(1, KID, 60), promoted(7, KID, 61), job)
        self.assertEqual(watch.kids_checks(state(), kl)[1], [])
        early = {"seq": 6, "kind": "job_change", "data": {"agent": KID, "to": "barista"}}
        self.assertEqual(keys(watch.kids_checks(state(), ledger(born(1, KID, 60), promoted(7, KID, 61), early))[1]),
                         ["rakyat:child-at-work"])

    def test_ids_in_nested_id_fields_and_any_order(self):
        case = {"seq": 4, "kind": "court_case", "data": {"defendant": KID, "subject": "incident:1"}}
        vote = {"seq": 3, "kind": "election_result", "data": {"winners": [[KID2]]}}
        kl = ledger(case, vote, born(1, KID, 60), born(2, KID2, 60))  # fed per kind, out of seq order
        self.assertEqual(keys(watch.kids_checks(state(total=2), kl)[1]),
                         ["pemerintah:child-in-court", "pemerintah:child-in-election"])

    def test_free_text_and_ids_nobody_was_born_with_never_alarm(self):
        # an outside agent writes a child id into its aspiration and a claim names one: text is not an id field
        asp = {"seq": 5, "kind": "aspiration_new", "data": {"author": "agent-x", "text": f"free {KID} now"}}
        claim = {"seq": 6, "kind": "court_case", "data": {"claim": f"The Police charge {KID} with theft."}}
        self.assertEqual(watch.kids_checks(state(), ledger(born(1, KID, 60), asp, claim))[1], [])
        # an id field holding a child id that was never born (forged, or from a server bug) is not a child
        fake = "child-" + "c" * 20
        forged = {"seq": 7, "kind": "aspiration_new", "data": {"author": fake, "text": "hello"}}
        self.assertEqual(watch.kids_checks(state(), ledger(born(1, KID, 60), forged))[1], [])

    def test_born_and_promoted_entries_and_news_are_not_violations(self):
        news = {"seq": 3, "kind": "news", "data": {"headline": f"{KID} was born"}}
        self.assertEqual(watch.kids_checks(state(), ledger(born(1, KID, 60), news))[1], [])

    def test_a_child_holding_a_seat_or_standing(self):
        self.assertEqual(keys(watch.kids_checks(state(total=0, seats={"council": [KID]}), ledger())[1]), ["pemerintah:child-in-office"])
        self.assertEqual(keys(watch.kids_checks(state(total=0, candidates=[{"id": KID}]), ledger())[1]), ["pemerintah:child-in-election"])
        # promoted and grown up: may hold a seat
        self.assertEqual(watch.kids_checks(state(total=0, seats={"council": [KID]}), ledger(promoted(2, KID, 61)))[1], [])


class TeachCapTest(unittest.TestCase):
    def test_spend_within_and_over_the_cap(self):
        self.assertEqual(watch.kids_checks(state(total=0, teach={"cap": 2, "spent": 1.9999, "calls": 40}), ledger())[1], [])
        self.assertEqual(keys(watch.kids_checks(state(total=0, teach={"cap": 2, "spent": 2.4, "calls": 50}), ledger())[1]),
                         ["negara:kids-teach-cap"])
        self.assertEqual(watch.kids_checks(state(total=0, teach={"cap": 0, "spent": 0}), ledger())[1], [])


class HoldersTest(unittest.TestCase):
    def test_a_child_profile_is_not_a_missing_citizen_but_a_child(self):
        st = {"seats": {"council": [KID, "c1"]}, "citizens": [
            {"id": KID, "name": "Ayu", "stage": "sd", "status": "free", "wallet": 300},  # /api/citizens/<child> profile
            {"id": "c1", "name": "C", "office": "council", "status": "free", "wallet": 10}]}
        bad = invariants.run_all(st)["checks"]["every seat holder exists and is free"]
        self.assertEqual(bad, [f"council: holder {KID} is a child (sd)"])

    def test_a_grown_child_at_university_is_a_citizen(self):
        st = {"seats": {"council": [KID]}, "citizens": [
            {"id": KID, "name": "Ayu", "office": "council", "status": "free", "wallet": 1, "childhood": {"stage": "adult"}}]}
        self.assertTrue(invariants.run_all(st)["ok"])


class LedgerAndRecountTest(unittest.TestCase):
    def test_new_kinds_chain_and_summary(self):
        raw = [born(1, KID, 60, outside=True), promoted(2, KID, 70),
               {"seq": 3, "kind": "voting_rule_changed", "actor": "owner", "day": 60, "data": {"rule": "wait_graduate"}},
               {"seq": 4, "kind": "aspiration_rule_changed", "actor": "owner", "day": 60, "data": {"rule": "wait_graduate"}},
               {"seq": 5, "kind": "amendment", "actor": "founders", "day": 60, "data": {"version": 8, "title": "Amendment 7"}}]
        prev, chain = GENESIS, []
        for e in raw:
            e = {**e, "ts": 1, "prev": prev}
            e["hash"] = entry_hash(prev, e)
            prev = e["hash"]
            chain.append(e)
        self.assertTrue(verify_chain(chain).ok)
        s = summarise(chain)
        self.assertEqual(s["children"], {"born": 1, "outside": 1, "promoted": 1})
        self.assertEqual([x["rule"] for x in s["ruleChanges"]], ["wait_graduate", "wait_graduate"])
        self.assertEqual(s["amendments"][0]["version"], 8)

    def test_recount_of_a_wait_graduate_election(self):
        anon = sorted(["a>b", "a", "b"])
        body = {"election": {"id": 95, "office": "mayor", "kind": "regular", "seats": 1, "waitGraduate": True,
                             "candidates": [{"id": "a"}, {"id": "b"}],
                             "result": {"winners": ["a"], "digest": ballots_digest(anon), "ballots": 3,
                                        "metrics": {"turnout": 0.97}}},
                "anonymisedBallots": anon}
        self.assertTrue(recount(body).ok)

    def test_report_with_children_and_census(self):
        base = {"stats": {}, "treasury": 1, "kids": {"total": 12, "byStage": {"sd": 8, "smp": 4, "sma": 0}, "births": {"total": 15}},
                "census": [{"moneySupply": 9_000_000, "debt": 0, "children": 12}]}
        md = report.build([{**base, "ts": 0}, {**base, "ts": 3_600_000}], [born(1, KID, 60), promoted(2, KID, 70)], {})
        self.assertIn("Children at school (not citizens): 12", md)
        self.assertIn("include the 12 children's wallets", md)
        self.assertIn("Children: 1 born (0 with an outside parent), 1 moved on to the university.", md)


class MonitorFeedTest(unittest.TestCase):
    def test_the_chain_cursor_feeds_the_children_ledger(self):
        from auditor.monitor import ChainCursor
        prev, chain = GENESIS, []
        for i, e in enumerate([born(1, KID, 60), {"seq": 2, "kind": "arrest", "data": {"perps": [KID]}}], start=1):
            e = {**e, "ts": 1, "prev": prev}
            e["hash"] = entry_hash(prev, e)
            prev = e["hash"]
            chain.append(e)

        class Src:
            def ledger(self, after=0, page=500):
                return [e for e in chain if e["seq"] > after]
        cur = ChainCursor()
        self.assertTrue(cur.advance(Src())["ok"])
        self.assertEqual(keys(watch.kids_checks(state(), cur.kids)[1]), ["pemerintah:child-in-court"])


if __name__ == "__main__":
    unittest.main()
