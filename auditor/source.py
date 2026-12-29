"""Where the auditor reads from: the public HTTP API of a running republic, or its SQLite file.

Only public, read-only endpoints are used. The auditor never sends the admin token and never
writes to the database (the SQLite file is opened read-only through a URI).
"""
from __future__ import annotations

import email.utils
import json
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterator

USER_AGENT = "country-ai-auditor/1.0"
RATE_LIMIT_RETRIES = 10     # HTTP 429 waits per request (a full minute window each at most)
RATE_LIMIT_MAX_WAIT = 60.0  # never wait longer than this on one 429, whatever the header says
RATE_LIMIT_DEFAULT = 5.0    # wait when the server sends no usable `retry-after`


STARTING_RETRY_S = 3.0      # 503 {starting: true} without a retry-after: ask again after this
STARTING_MAX_S = 300.0      # a server still starting after 5 minutes is an alarm, not a restart


class ServerStarting(ConnectionError):
    """The server answered 503 {starting: true} (being replaced) for longer than STARTING_MAX_S."""


def _is_starting(e: urllib.error.HTTPError) -> bool:
    """A 503 from the starting worker (src/starting.mjs): JSON {starting: true} for /api/*. Any other 503 is not."""
    try:
        body = json.loads((e.read() or b"{}").decode("utf-8", "replace"))
    except (ValueError, OSError):
        return False
    return isinstance(body, dict) and body.get("starting") is True


def retry_after(value: str | None, now: float | None = None) -> float:
    """Seconds to wait from a `retry-after` header (delta-seconds or an HTTP date), capped at 60 s."""
    wait = RATE_LIMIT_DEFAULT
    if value:
        value = value.strip()
        try:
            wait = float(value)
        except ValueError:
            try:
                when = email.utils.parsedate_to_datetime(value).timestamp()
                wait = when - (time.time() if now is None else now)
            except (TypeError, ValueError, IndexError, OverflowError):
                wait = RATE_LIMIT_DEFAULT
    if wait != wait:  # NaN
        wait = RATE_LIMIT_DEFAULT
    return max(1.0, min(RATE_LIMIT_MAX_WAIT, wait))


class ApiSource:
    def __init__(self, base: str, timeout: float = 30.0, retries: int = 3):
        parsed = urllib.parse.urlparse(base)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError(f"not an http(s) URL: {base!r}")
        self.base = base.rstrip("/")
        self.timeout = timeout
        self.retries = retries
        self.starting_waited = 0.0  # seconds spent waiting on 503 {starting: true}; the monitor resets it per round

    def get(self, path: str, **params: Any) -> Any:
        query = ("?" + urllib.parse.urlencode(params)) if params else ""
        url = self.base + path + query
        last: Exception | None = None
        attempt = limited = 0
        while attempt < self.retries:
            try:
                req = urllib.request.Request(url, headers={"user-agent": USER_AGENT, "accept": "application/json"})
                with urllib.request.urlopen(req, timeout=self.timeout) as res:  # noqa: S310 (scheme checked above)
                    return json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return None
                last = e
                if e.code == 503 and _is_starting(e):
                    # the server is being replaced (src/starting.mjs: 503 {starting: true}): not down. Wait as told
                    # and ask again, without spending a retry, for up to STARTING_MAX_S in all
                    header = e.headers.get("retry-after") if e.headers else None
                    wait = retry_after(header) if header else STARTING_RETRY_S
                    if self.starting_waited + wait > STARTING_MAX_S:
                        raise ServerStarting(f"GET {url}: the server has been starting for over "
                                             f"{int(self.starting_waited)} s (503 starting)") from e
                    self.starting_waited += wait
                    self.sleep(wait)
                    continue
                if e.code == 429 and limited < RATE_LIMIT_RETRIES:
                    # rate limited (the archive allows 60 requests a minute per IP): wait as told, then try
                    # again without spending one of the normal retries
                    limited += 1
                    self.sleep(retry_after(e.headers.get("retry-after") if e.headers else None))
                    continue
            except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError) as e:
                last = e
            attempt += 1
            self.sleep(1.5 * attempt)
        raise ConnectionError(f"GET {url} failed after {attempt} attempts and {limited} rate-limit waits: {last}")

    @staticmethod
    def sleep(seconds: float) -> None:
        time.sleep(seconds)

    def state(self) -> dict:
        return self.get("/api/state")

    def ledger(self, after: int = 0, page: int = 500) -> Iterator[dict]:
        while True:
            body = self.get("/api/ledger", after=after, limit=page)
            entries = (body or {}).get("entries") or []
            yield from entries
            if len(entries) < page:
                return
            after = entries[-1]["seq"]

    def ledger_kind(self, kind: str, after: int = 0, page: int = 500) -> Iterator[dict]:
        """Entries of one kind only (server-side filter); the chain check still needs the full ledger."""
        while True:
            body = self.get("/api/ledger", kind=kind, after=after, limit=page)
            entries = (body or {}).get("entries") or []
            yield from (e for e in entries if e.get("kind") == kind)  # ignore the filter if a server lacks it
            if len(entries) < page:
                return
            after = entries[-1]["seq"]

    def decisions(self, after: int = 0, type: str | None = None, agent: str | None = None, page: int = 500) -> Iterator[dict]:
        """The full decision log (`/api/state.decisions` holds only the last 120)."""
        params = {k: v for k, v in (("type", type), ("agent", agent)) if v}
        while True:
            body = self.get("/api/decisions", after=after, limit=page, **params)
            if body is None:
                raise LookupError("/api/decisions not available")
            entries = body.get("entries") or []
            yield from entries
            if len(entries) < page:
                return
            after = entries[-1]["id"]

    def citizen(self, cid: str) -> dict | None:
        """One citizen from /api/citizens/<id> (None when the server has no such citizen)."""
        if not cid or len(cid) > 40 or not all(ch.isalnum() or ch == "-" for ch in cid):
            return None
        body = self.get(f"/api/citizens/{urllib.parse.quote(cid)}")
        return (body or {}).get("citizen")

    def state_with_holders(self) -> dict:
        """`/api/state` lists only the notable citizens; add every seat holder it leaves out, so the
        invariants judge holders from their own record instead of calling them "not a citizen"."""
        st = self.state()
        listed = {a.get("id") for a in st.get("citizens") or []}
        missing = sorted({i for ids in (st.get("seats") or {}).values() for i in ids or [] if i not in listed})
        extra, unverified = [], []
        for i in missing:
            try:
                c = self.citizen(i)
            except (ConnectionError, OSError, ValueError):
                unverified.append(i)  # could not ask: never report a failed lookup as a missing citizen
                continue
            if c:
                extra.append(c)
        if extra or unverified:
            st = {**st, "citizens": [*(st.get("citizens") or []), *extra], "_unverifiedHolders": unverified}
        return st

    def public_docs(self, st: dict, family=None, profiles: int = 8) -> dict:
        """Public bodies to scan for private keys (besides /api/state): the citizens and children lists and a few
        profiles: first the people of the latest marriages and adoptions (FamilyLedger), then the seat holders. The
        state's citizen list (publicCitizen) carries no romance, so it cannot tell who has one. Each read is optional."""
        docs: dict = {}
        for path in ("/api/citizens", "/api/children"):
            try:
                body = self.get(path)
                if body is not None:
                    docs[path] = body
            except ConnectionError:
                pass
        ids: list[str] = []
        holders = [i for office in ("president", "vice_president", "minister", "council", "mayor", "judge")
                   for i in (st.get("seats") or {}).get(office) or []]
        for cid in [*(family.recent_ids(profiles) if family is not None else []), *holders]:
            if isinstance(cid, str) and cid not in ids:
                ids.append(cid)
        for cid in ids[:profiles]:
            try:
                c = self.citizen(cid)
                if c:
                    docs[f"/api/citizens/{cid}"] = c
            except ConnectionError:
                pass
        return docs

    def policies(self) -> list[dict]:
        body = self.get("/api/policies")
        return body if isinstance(body, list) else []

    def health(self) -> dict:
        return self.get("/api/health") or {}

    def ledger_head(self) -> dict:
        return (self.get("/api/ledger", after=0, limit=1) or {}).get("head") or {}

    def server_verify(self) -> dict:
        return self.get("/api/ledger/verify") or {}

    def elections(self) -> list[dict]:
        return (self.get("/api/elections") or {}).get("elections") or []

    def election(self, eid: int) -> dict | None:
        return self.get(f"/api/elections/{int(eid)}")


class SqliteSource:
    """Read a copy of the republic's country.db (for example a backup pulled from the volume)."""

    def __init__(self, file: str):
        uri = "file:" + urllib.parse.quote(file.replace("\\", "/")) + "?mode=ro"
        self.db = sqlite3.connect(uri, uri=True)
        self.db.row_factory = sqlite3.Row

    def ledger(self, after: int = 0, page: int = 500) -> Iterator[dict]:
        for row in self.db.execute("SELECT * FROM ledger WHERE seq > ? ORDER BY seq", (after,)):
            yield {**dict(row), "data": json.loads(row["data"])}

    def state(self) -> dict:
        row = self.db.execute("SELECT json FROM state WHERE id = 1").fetchone()
        return json.loads(row["json"]) if row else {}

    def close(self) -> None:
        self.db.close()


class JsonlSource:
    """A ledger exported as JSON Lines (scripts/ops/export-ledger.sh)."""

    def __init__(self, file: str):
        self.file = file

    def ledger(self, after: int = 0, page: int = 500) -> Iterator[dict]:
        with open(self.file, encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    e = json.loads(line)
                    if e.get("seq", 0) > after:
                        yield e


def open_source(target: str) -> ApiSource | SqliteSource | JsonlSource:
    if target.startswith(("http://", "https://")):
        return ApiSource(target)
    if target.endswith((".jsonl", ".ndjson")):
        return JsonlSource(target)
    return SqliteSource(target)
