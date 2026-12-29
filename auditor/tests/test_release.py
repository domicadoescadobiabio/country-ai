"""Creative ideas (kreatif K8) and releases without errors (rilis-tanpa-error): a 503 {starting: true} is a server
being replaced, waited out up to 5 minutes; fields not on production yet never alarm."""
import email.message
import io
import json
import unittest
import urllib.error
from unittest import mock

from auditor import report, watch
from auditor import source
from auditor.source import ApiSource, ServerStarting


def creative(**c):
    return {"day": 60, "daily": {"ideas": {"open": 3, "creative": {"ideas": 40, "distinctTopics7d": 4, **c}}}}


class CreativeTest(unittest.TestCase):
    def keys(self, out):
        return sorted(a["key"] for a in out)

    def test_top3_only_after_seven_days_of_data(self):
        memo = {}
        st = creative(top3Share=0.96)
        self.assertEqual(watch.creative_checks(st, memo)[1], [])        # day 60: first seen
        st6 = {**creative(top3Share=0.96), "day": 66}
        self.assertEqual(watch.creative_checks(st6, memo)[1], [])       # 6 days of data
        st7 = {**creative(top3Share=0.96), "day": 67}
        self.assertEqual(self.keys(watch.creative_checks(st7, memo)[1]), ["rakyat:ideas-monotone"])

    def test_top3_needs_enough_ideas_and_a_number(self):
        memo = {"ideasSince": 50}
        self.assertEqual(watch.creative_checks(creative(top3Share=0.96, ideas=12), memo)[1], [])  # too few ideas
        self.assertEqual(watch.creative_checks(creative(top3Share=0.8), memo)[1], [])             # not above 0.8
        self.assertEqual(watch.creative_checks(creative(top3Share=None), memo)[1], [])            # no ideas this week

    def test_an_idea_waiting_more_than_four_days(self):
        self.assertEqual(watch.creative_checks(creative(oldestReviewDays=4), {})[1], [])
        self.assertEqual(self.keys(watch.creative_checks(creative(oldestReviewDays=5), {})[1]), ["rakyat:ideas-waiting"])
        self.assertEqual(watch.creative_checks(creative(oldestReviewDays=None), {})[1], [])

    def test_an_old_queue_being_drained_is_not_an_alarm(self):
        # #1913/#1922: day 50, 185 overdue, cleared 40 a day: falling every day, no alarm
        memo = {}
        for day, overdue in ((50, 185), (51, 145), (52, 105), (53, 65)):
            st = {**creative(oldestReviewDays=10, overdue=overdue), "day": day}
            self.assertEqual(watch.creative_checks(st, memo)[1], [], day)
        # down to the daily cap: an idea still over 4 days means the clearing is not keeping up
        st = {**creative(oldestReviewDays=6, overdue=25), "day": 54}
        self.assertEqual(self.keys(watch.creative_checks(st, memo)[1]), ["rakyat:ideas-waiting"])

    def test_a_queue_that_stops_falling_alarms(self):
        memo = {}
        watch.creative_checks({**creative(oldestReviewDays=10, overdue=185), "day": 50}, memo)
        out = watch.creative_checks({**creative(oldestReviewDays=11, overdue=185), "day": 51}, memo)[1]
        self.assertEqual(self.keys(out), ["rakyat:ideas-waiting"])
        self.assertIn("185 overdue, yesterday 185", out[0]["text"])

    def test_no_yesterday_yet_and_a_big_queue_waits_for_a_second_day(self):
        self.assertEqual(watch.creative_checks({**creative(oldestReviewDays=10, overdue=185), "day": 50}, {})[1], [])

    def test_without_overdue_the_plain_rule(self):
        self.assertEqual(self.keys(watch.creative_checks(creative(oldestReviewDays=5), {})[1]), ["rakyat:ideas-waiting"])

    def test_before_the_release_the_field_is_absent(self):
        # production today: daily.ideas without `creative`
        st = {"day": 50, "daily": {"ideas": {"open": 70, "review": 185, "expired": 45}}}
        self.assertEqual(watch.creative_checks(st, {}), (None, []))
        self.assertEqual(watch.creative_checks({}, {}), (None, []))
        res = watch.evaluate(st, None, None, {})
        self.assertEqual(res["alarms"], [])
        self.assertIsNone(res["ideas"])


def http_503(body, retry=None):
    h = email.message.Message()
    if retry is not None:
        h["retry-after"] = retry
    return urllib.error.HTTPError("http://x/api/state", 503, "unavailable", h, io.BytesIO(json.dumps(body).encode()))


class Ok:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return b'{"ok": true}'


class StartingTest(unittest.TestCase):
    def setUp(self):
        self.waits = []
        self.src = ApiSource("http://x")
        self.src.sleep = self.waits.append

    def test_a_release_is_waited_out_without_spending_retries(self):
        replies = [http_503({"starting": True, "retryAfter": 3}, "3") for _ in range(9)] + [Ok()]  # ~27 s, like 116b6a2d
        with mock.patch("urllib.request.urlopen", side_effect=replies):
            self.assertEqual(self.src.get("/api/state"), {"ok": True})
        self.assertEqual(self.waits, [3.0] * 9)
        self.assertEqual(self.src.starting_waited, 27.0)

    def test_over_five_minutes_is_an_alarm(self):
        with mock.patch("urllib.request.urlopen", side_effect=lambda *a, **k: (_ for _ in ()).throw(http_503({"starting": True}))):
            with self.assertRaises(ServerStarting):
                self.src.get("/api/state")
        self.assertLessEqual(self.src.starting_waited, source.STARTING_MAX_S)
        self.assertGreater(self.src.starting_waited, source.STARTING_MAX_S - 4)
        self.assertEqual(watch.starting_alarm(self.src.starting_waited)["key"], "negara:starting-too-long")

    def test_any_other_503_is_an_ordinary_failure(self):
        with mock.patch("urllib.request.urlopen", side_effect=lambda *a, **k: (_ for _ in ()).throw(http_503({"error": "bad gateway"}))):
            with self.assertRaises(ConnectionError) as cm:
                self.src.get("/api/state")
        self.assertNotIsInstance(cm.exception, ServerStarting)
        self.assertEqual(self.src.starting_waited, 0.0)

    def test_the_monitor_alarms_and_the_report_does_not_call_a_release_an_outage(self):
        from auditor.monitor import ChainCursor, observe

        class Src(ApiSource):
            def state(self):
                self.starting_waited = 301.0
                raise ServerStarting("starting for over 300 s")
        obs = observe(Src("http://x"), ChainCursor(), set(), {})
        self.assertEqual(obs["watch"]["opened"], ["negara:starting-too-long"])
        ok = {"stats": {}, "treasury": 1, "startingWaitS": 27.0}
        md = report.build([{**ok, "ts": 0}, {**ok, "ts": 3_600_000}], None, {})
        self.assertIn("Waited out a server being replaced in 2 observation(s), longest 27 s.", md)
        self.assertIn("Reachable in 2/2 observations", md)


if __name__ == "__main__":
    unittest.main()
