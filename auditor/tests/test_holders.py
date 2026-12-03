"""Seat holders missing from the (notable-only) state list are looked up one by one before the invariants run."""
import unittest

from auditor import invariants
from auditor.source import ApiSource


class FakeSource(ApiSource):
    def __init__(self, state, people):
        super().__init__("http://x")
        self._state, self._people, self.asked = state, people, []

    def state(self):
        return self._state

    def get(self, path, **params):
        cid = path.rsplit("/", 1)[-1]
        self.asked.append(cid)
        return {"citizen": self._people[cid]} if cid in self._people else None


def holder(cid, office, status="free"):
    return {"id": cid, "name": cid, "office": office, "status": status, "wallet": 10}


class HoldersTest(unittest.TestCase):
    def st(self):
        return {"seats": {"president": ["p"], "council": ["c1", "c2"]}, "citizens": [holder("c1", "council")]}

    def test_missing_holders_are_fetched_and_the_check_passes(self):
        src = FakeSource(self.st(), {"p": holder("p", "president"), "c2": holder("c2", "council")})
        res = invariants.run_all(src.state_with_holders())
        self.assertEqual(res["checks"]["every seat holder exists and is free"], [])
        self.assertEqual(sorted(src.asked), ["c2", "p"])  # only the ones the state left out

    def test_a_holder_who_really_does_not_exist_is_still_reported(self):
        src = FakeSource(self.st(), {"p": holder("p", "president")})
        bad = invariants.run_all(src.state_with_holders())["checks"]["every seat holder exists and is free"]
        self.assertEqual(bad, ["council: holder c2 is not a citizen"])

    def test_a_jailed_holder_fetched_from_its_record_is_reported(self):
        src = FakeSource(self.st(), {"p": holder("p", "president", "jailed"), "c2": holder("c2", "council")})
        res = invariants.run_all(src.state_with_holders())
        self.assertEqual(res["checks"]["nobody in jail holds an office"], ["p is jailed but holds president"])

    def test_a_failed_lookup_is_skipped_not_reported(self):
        class Flaky(FakeSource):
            def get(self, path, **params):
                if path.endswith("/c2"):
                    raise ConnectionError("502")
                return super().get(path, **params)
        src = Flaky(self.st(), {"p": holder("p", "president")})
        st = src.state_with_holders()
        self.assertEqual(st["_unverifiedHolders"], ["c2"])
        self.assertEqual(invariants.run_all(st)["checks"]["every seat holder exists and is free"], [])

    def test_unchecked_holders_show_in_the_report(self):
        from auditor import report
        base = {"ts": 0, "stats": {}, "treasury": 0, "invariants": {"checks": {"every seat holder exists and is free": []}}}
        md = report.build([{**base, "unverifiedHolders": ["c2"]}, {**base, "ts": 3_600_000, "unverifiedHolders": ["c2"]}], None)
        self.assertIn("seat holders not checked (their /api/citizens lookup failed): c2 (2×)", md)

    def test_odd_ids_are_never_requested(self):
        src = FakeSource({"seats": {"council": ["../admin"]}, "citizens": []}, {})
        src.state_with_holders()
        self.assertEqual(src.asked, [])


if __name__ == "__main__":
    unittest.main()
