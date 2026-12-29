"""Love, family and the vote (nikah-selingkuh, adopsi, #1865, #1872): ledger consistency, love numbers, outside voting
power, owner clusters, and the secret-leak alarm. Older servers (none of these fields) give no alarm."""
import unittest

from auditor import watch
from auditor.family import FamilyLedger


def e(seq, kind, **data):
    return {"seq": seq, "kind": kind, "data": data}


def fam(*entries):
    fl = FamilyLedger()
    for x in entries:
        fl.feed(x)
    return fl


class FamilyLedgerTest(unittest.TestCase):
    def test_a_clean_story(self):
        fl = fam(e(1, "marriage", a="ann", b="bob", day=1, fee=100), e(2, "adoption", child="sam", parents=["ann", "bob"], day=2, grant=300),
                 e(3, "divorce", a="ann", b="bob", day=9), e(4, "marriage", a="ann", b="cid", day=12, fee=0))
        self.assertEqual(fl.violations(), [])
        self.assertEqual(fl.summary(), {"marriages": 2, "divorces": 1, "adoptions": 1})

    def test_unsorted_twice_and_divorce_without_marriage(self):
        bad = fam(e(1, "marriage", a="bob", b="ann", day=1), e(2, "marriage", a="ann", b="cid", day=2),
                  e(3, "divorce", a="dan", b="eve", day=3)).violations()
        self.assertTrue(any("not sorted" in x for x in bad))
        self.assertTrue(any("already married" in x for x in bad))
        self.assertTrue(any("were not married" in x for x in bad))

    def test_adoption_parents_and_grant(self):
        bad = fam(e(1, "adoption", child="s1", parents=["ann"], grant=10), e(2, "adoption", child="s2", parents=["ann", "ann"], grant=10),
                  e(3, "adoption", child="s3", parents=["bob", "ann"], grant=10), e(4, "adoption", child="s4", parents=["ann", "bob"], grant=301),
                  e(5, "adoption", child="s5", parents=["ann", "bob"], grant=-1)).violations()
        self.assertEqual(sum("exactly two different parents" in x for x in bad), 2)
        self.assertEqual(sum("not sorted" in x for x in bad), 1)
        self.assertEqual(sum("money created" in x for x in bad), 2)

    def test_no_marriage_between_family(self):
        born = e(1, "child_born", child="kid", parents=["ann", "bob"], day=1)
        sib = e(2, "adoption", child="sis", parents=["ann", "cid"], day=2, grant=0)
        self.assertTrue(any("are family" in x for x in fam(born, e(3, "marriage", a="ann", b="kid")).violations()))  # parent-child
        self.assertTrue(any("are family" in x for x in fam(born, sib, e(3, "marriage", a="kid", b="sis")).violations()))  # half-siblings
        # in-laws for ever: dan married bob, divorced, then marries bob's child
        inlaw = fam(born, e(3, "marriage", a="bob", b="dan"), e(4, "divorce", a="bob", b="dan"), e(5, "marriage", a="dan", b="kid"))
        self.assertTrue(any("are family" in x for x in inlaw.violations()))

    def test_fed_out_of_order(self):
        fl = fam(e(3, "divorce", a="ann", b="bob"), e(1, "marriage", a="ann", b="bob"))
        self.assertEqual(fl.violations(), [])

    def test_alarm_and_old_server(self):
        self.assertEqual([a["key"] for a in watch.family_alarm(fam(e(1, "divorce", a="x", b="y")))], ["rakyat:family-ledger"])
        self.assertEqual(watch.family_alarm(FamilyLedger()), [])
        self.assertEqual(watch.family_alarm(None), [])


class HardeningTest(unittest.TestCase):
    """Security run 1666: profile ids from the family ledger and the seat holders, more secret keys, genesis reset."""

    # the real shape of a citizen in /api/state.citizens (server.mjs publicCitizen): no romance at all
    PUBLIC = {"id": "c1", "name": "C One", "model": "qwen", "tier": "citizen", "color": "#fff", "bio": "", "origin": "native",
              "office": None, "status": "free", "jailUntil": 0, "detainedDay": None, "wallet": 10, "traits": {}, "joined": 0,
              "training": [], "lessons": [], "record": [], "skill": {}, "brain": None, "city": "neura", "faction": "civilian",
              "debt": 0, "rank": None, "rankSince": None, "quals": {}, "termEnds": None, "practice": {}, "joinedDay": 0,
              "drills": [], "reviews": [], "stats": {}, "diary": [], "home": None, "goal": None, "reputation": 50,
              "resisted": 0, "goalsDone": 0, "occupation": "citizen", "job": None}

    def source(self, profiles):
        from auditor.source import ApiSource

        class Src(ApiSource):
            asked: list = []

            def get(self, path, **params):
                if path.startswith("/api/citizens/"):
                    cid = path.rsplit("/", 1)[-1]
                    self.asked.append(cid)
                    return {"citizen": profiles[cid]} if cid in profiles else None
                return {"citizens": []}
        s = Src("http://x")
        s.asked = []
        return s

    def test_profiles_come_from_the_family_ledger_then_the_seat_holders(self):
        st = {"citizens": [dict(self.PUBLIC)], "seats": {"president": ["pres"], "council": ["c1"]}}
        fl = fam(e(1, "marriage", a="ann", b="bob"), e(2, "adoption", child="sam", parents=["ann", "bob"], grant=0))
        leak = {"id": "sam", "romance": {"partner": None}, "adopt": {"adoptTrial": 1}}
        src = self.source({"sam": leak, "ann": {"id": "ann"}, "bob": {"id": "bob"}, "pres": {"id": "pres"}, "c1": {"id": "c1"}})
        docs = src.public_docs(st, fl)
        self.assertEqual(src.asked, ["sam", "ann", "bob", "pres", "c1"])  # newest family first, then the holders
        self.assertIn("adoptTrial", watch.secret_leaks(docs)[0]["text"])
        # the old rule (citizens with a romance in the state list) would have scanned nobody: publicCitizen has none
        self.assertNotIn("romance", self.PUBLIC)

    def test_without_a_family_ledger_the_holders_are_still_scanned(self):
        src = self.source({"pres": {"id": "pres", "romance": {"divorcing": {"day": 3}}}})
        docs = src.public_docs({"citizens": [], "seats": {"president": ["pres"]}}, None)
        self.assertIn("divorcing", watch.secret_leaks(docs)[0]["text"])

    def test_the_run_1666_keys(self):
        for k in ("favColor", "divorcing", "affairCool", "refusedBy", "exes", "wronged", "adoptTrial", "adoptLeft"):
            self.assertIn(k, watch.SECRET_KEYS)
            self.assertEqual(len(watch.secret_leaks({"/p": {"citizen": {"romance": {k: 1}}}})), 1, k)
        # what publicRomance may show stays quiet
        public = {"/p": {"citizen": {"romance": {"partner": "b", "partnerSince": 3, "crush": "c", "crushWhy": "warm",
                                                   "engaged": {"to": "b", "day": 4}, "married": {"to": "b", "day": 5},
                                                   "identity": {"gender": "woman", "loves": "anyone"}}}}}
        self.assertEqual(watch.secret_leaks(public), [])

    def test_admin_reset_refounded_empties_it_too(self):
        # /api/admin/reset writes `refounded` in the same ledger (seq goes on)
        fl = fam(e(1, "marriage", a="ann", b="bob"), {"seq": 2, "kind": "refounded", "data": {"reason": "admin reset"}},
                 e(3, "marriage", a="ann", b="cid"))
        self.assertEqual(fl.violations(), [])

    def test_one_off_watch_merges_resets_in_seq_order(self):
        from auditor import __main__ as cli
        ledger = [e(1, "marriage", a="ann", b="bob"), {"seq": 2, "kind": "refounded", "data": {}},
                  e(3, "marriage", a="ann", b="cid"), e(4, "divorce", a="ann", b="cid")]

        class Src:
            def ledger_kind(self, kind, after=0):
                return [x for x in ledger if x["kind"] == kind]
        fl = cli.family_ledger(Src())
        self.assertEqual(fl.violations(), [])  # fed per kind it would say "ann is already married"
        self.assertEqual(fl.summary(), {"marriages": 1, "divorces": 1, "adoptions": 0})

    def test_genesis_empties_the_family_ledger(self):
        fl = fam(e(1, "marriage", a="ann", b="bob"))
        fl.feed({"seq": 1, "kind": "genesis", "data": {"refounded": True}})
        fl.feed(e(2, "marriage", a="ann", b="cid"))  # the new republic: not "already married"
        self.assertEqual(fl.violations(), [])
        self.assertEqual(fl.summary()["marriages"], 1)


class LoveTest(unittest.TestCase):
    def st(self, love=None, couples=10, confess=None):
        st = {"daily": {"romance": {"couples": {"now": couples}, "confess": confess or {"yes": 5, "no": 5}}}}
        if love is not None:
            st["love"] = love
        return st

    def keys(self, st):
        return sorted(a["key"] for a in watch.love_checks(st)[1])

    def test_affairs_share(self):
        self.assertEqual(self.keys(self.st({"affairs": {"active": 3}})), [])            # 30%: not above
        self.assertEqual(self.keys(self.st({"affairs": {"active": 4}})), ["rakyat:affairs-share"])
        self.assertEqual(self.keys(self.st({"affairs": {"active": None}})), [])         # under 3: unknown, not 0

    def test_questions_at_0_or_100_percent(self):
        self.assertEqual(self.keys(self.st({"proposals": {"asked": 24, "yes": 24, "notYet": None}})), ["rakyat:love-question:proposals"])
        self.assertEqual(self.keys(self.st({"tempted": {"n": 19, "yes": 19}})), [])        # under 20 answers
        self.assertEqual(self.keys(self.st({"forgiven": {"yes": 12, "no": 10}})), [])
        self.assertEqual(self.keys(self.st({"forgiven": {"yes": None, "no": 25}})), [])    # null is not 0
        self.assertEqual(self.keys(self.st(None, confess={"yes": 0, "no": 30})), ["rakyat:love-question:confess"])

    def test_old_server(self):
        self.assertEqual(watch.love_checks({}), (None, []))


class OutsidePowerTest(unittest.TestCase):
    def st(self, count, citizens=11000, president_stage=None):
        st = {"config": {"outside": {"open": True, "count": count}}, "stats": {"citizens": citizens}, "elections": []}
        if president_stage:
            st["elections"] = [{"id": 120, "office": "president", "stage": president_stage}]
        return st

    def keys(self, st):
        return sorted(a["key"] for a in watch.outside_voting_power(st))

    def test_thresholds(self):
        self.assertEqual(self.keys(self.st(870)), [])                                   # 7.9%
        self.assertEqual(self.keys(self.st(880)), ["security:outside-voting-power-warn"])  # 8%
        self.assertEqual(self.keys(self.st(1320)), ["security:outside-voting-power"])      # 12%

    def test_presidential_election_open_above_the_warning(self):
        self.assertEqual(self.keys(self.st(900, president_stage="campaign")),
                         ["security:outside-before-president:120", "security:outside-voting-power-warn"])
        self.assertEqual(self.keys(self.st(500, president_stage="campaign")), [])
        self.assertEqual(self.keys(self.st(900, president_stage="done")), ["security:outside-voting-power-warn"])

    def test_old_server(self):
        self.assertEqual(watch.outside_voting_power({}), [])


class OwnerClusterTest(unittest.TestCase):
    def test_share_null_and_decided(self):
        st = {"elections": [
            {"id": 1, "result": {"metrics": {"largestOwnerShare": 0.06, "largestOwnerVotes": 660, "outsideShare": 0.07}}},
            {"id": 2, "result": {"metrics": {"largestOwnerShare": None, "largestOwnerVotes": None}}},
            {"id": 3, "result": {"metrics": {"largestOwnerShare": 0.02, "largestOwnerVotes": 220, "decidedByOutside": True, "outsideShare": 0.03}}},
            {"id": 4, "result": {"metrics": {"largestOwnerShare": 0.05, "largestOwnerVotes": 550}}}]}
        out = watch.owner_clusters(st, {9: {"largestOwnerShare": 0.2, "largestOwnerVotes": 2000, "outsideShare": 0.25, "decidedByOutside": False}})
        self.assertEqual(sorted(a["key"] for a in out),
                         ["pemerintah:owner-cluster:1", "pemerintah:owner-cluster:3", "pemerintah:owner-cluster:9"])
        self.assertIn("largestOwnerVotes 660, outsideShare 0.07", next(a for a in out if a["key"].endswith(":1"))["text"])

    def test_old_server(self):
        self.assertEqual(watch.owner_clusters({"elections": [{"id": 1, "result": {"metrics": {"turnout": 1}}}]}), [])
        # old metrics: largestOwnerShare 1.0 meant "the state owns every native voter", not an outside owner
        old = {"elections": [{"id": 12, "result": {"metrics": {"largestOwnerShare": 1, "outsideShare": 0}}}]}
        self.assertEqual(watch.owner_clusters(old, {110: {"largestOwnerShare": 1, "turnout": 1}}), [])

    def test_old_elections_sent_as_null_are_not_measured(self):
        # #1888: the server now sends #12-#110 with the three fields null: "not measured", never an alarm, and the
        # state's null wins over an older ledger entry that still carries largestOwnerShare 1.0
        nulls = {"largestOwnerVotes": None, "largestOwnerShare": None, "decidedByOutside": None, "outsideShare": 0}
        st = {"elections": [{"id": i, "result": {"metrics": dict(nulls)}} for i in (12, 64, 110)]}
        self.assertEqual(watch.owner_clusters(st, {110: {"largestOwnerShare": 1.0, "largestOwnerVotes": None}}), [])
        # a small cluster (null share) whose removal still flips the result is reported
        small = {"elections": [{"id": 130, "result": {"metrics": {**nulls, "decidedByOutside": True}}}]}
        self.assertEqual([a["key"] for a in watch.owner_clusters(small)], ["pemerintah:owner-cluster:130"])


class SecretLeakTest(unittest.TestCase):
    def test_every_secret_key_anywhere(self):
        for k in sorted(watch.SECRET_KEYS):
            docs = {"/api/citizens/ann": {"citizen": {"romance": {"partner": "bob", k: {"x": 1}}}}}
            out = watch.secret_leaks(docs)
            self.assertEqual([a["key"] for a in out], ["security:secret-leak"], k)
            self.assertIn(f"/api/citizens/ann.citizen.romance.{k}", out[0]["text"])

    def test_the_adoption_keys_added_for_security(self):
        for k in ("adoptNoUntil", "again", "leaveAsked", "adoptNext"):
            self.assertIn(k, watch.SECRET_KEYS)
        doc = {"/api/citizens/s1": {"citizen": {"adopt": {"by": ["a", "b"], "again": {"day": 4}, "leaveAsked": 5}}}}
        self.assertIn("leaveAsked", watch.secret_leaks(doc)[0]["text"])
        # a poke line that merely says "again" in text is not a key
        self.assertEqual(watch.secret_leaks({"/api/state": {"feed": {"life": [{"text": "Again? 3rd poke today."}]}}}), [])

    def test_inside_lists_and_clean_bodies(self):
        self.assertEqual(len(watch.secret_leaks({"/api/citizens": {"citizens": [{"id": "a"}, {"id": "b", "spark": 1}]}})), 1)
        clean = {"/api/state": {"love": {"affairs": {"active": 3}}, "daily": {"romance": {"couples": {"now": 2}}}}}
        self.assertEqual(watch.secret_leaks(clean), [])  # "affairs" (the count) is public; "affair" is not

    def test_evaluate_scans_the_state_too(self):
        res = watch.evaluate({"citizens": [{"id": "a", "romance": {"taste": ["smart"]}}]}, None, None, {})
        self.assertIn("security:secret-leak", [a["key"] for a in res["alarms"]])


if __name__ == "__main__":
    unittest.main()
