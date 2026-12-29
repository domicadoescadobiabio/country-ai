"""Marriage, divorce, adoption and births as the ledger records them (nikah-selingkuh, adopsi), checked on their own.

Fed entry by entry (any order: `violations()` sorts by seq). Checks:
  * marriage {a, b, day, fee}: ids sorted and different; neither is already married (no second marriage before a divorce);
  * divorce {a, b, day}: only a couple that is married to each other;
  * adoption {child, parents: [x, y], day, grant}: exactly two different parents, sorted, not the child; the grant is a
    whole transfer between 0 and two parents' grants (no money created);
  * no marriage between family the ledger knows of: parent and child, or two who share a parent (child_born and adoption,
    blood or adopted), and the family of a spouse from an earlier marriage (in-laws, for ever).
Older servers have none of these kinds: nothing to check, no alarm.
"""
from __future__ import annotations

KINDS = ("marriage", "divorce", "adoption", "child_born")
RESETS = ("genesis", "refounded")  # entries that start a new republic: the family ledger starts empty again
GRANT_EACH = 150      # KIDS_GRANT_EACH: an adoption moves at most this much from each parent
GRANT_SLACK = 0.01    # rounding of a published amount


class FamilyLedger:
    def __init__(self) -> None:
        self.entries: list[dict] = []
        self._seen: set[int] = set()

    def feed(self, e: dict) -> None:
        if e.get("kind") in RESETS:
            # a (re)founded republic has new people: the old marriages say nothing about them. A refound writes
            # `genesis` in a new ledger (server.mjs refound); /api/admin/reset writes `refounded` in the same one
            self.entries, self._seen = [], set()
            return
        if e.get("kind") in KINDS and e.get("seq") not in self._seen:
            self._seen.add(e.get("seq"))
            self.entries.append(e)

    def violations(self) -> list[str]:
        out: list[str] = []
        spouse: dict[str, str] = {}               # who is married to whom now
        parents: dict[str, set[str]] = {}        # child -> parents (born or adopted)
        kids: dict[str, set[str]] = {}           # parent -> children
        in_laws: dict[str, set[str]] = {}        # id -> family by an earlier marriage (for ever)

        def family(x: str) -> set[str]:
            fam = set(parents.get(x, set())) | set(kids.get(x, set()))
            for p in parents.get(x, set()):
                fam |= kids.get(p, set())        # siblings, half-siblings included
            fam |= in_laws.get(x, set())
            fam.discard(x)
            return fam

        for e in sorted(self.entries, key=lambda e: e.get("seq") or 0):
            kind, d, seq = e.get("kind"), e.get("data") or {}, e.get("seq")
            if kind in ("child_born", "adoption"):
                child, ps = d.get("child"), [p for p in (d.get("parents") or []) if isinstance(p, str)]
                if kind == "adoption":
                    if len(ps) != 2 or len(set(ps)) != 2 or child in ps:
                        out.append(f"adoption seq {seq}: {child} must have exactly two different parents, got {ps}")
                    elif ps != sorted(ps):
                        out.append(f"adoption seq {seq}: parents not sorted {ps}")
                    grant = d.get("grant")
                    if not isinstance(grant, (int, float)) or isinstance(grant, bool) or grant < 0 \
                            or grant > 2 * GRANT_EACH + GRANT_SLACK:
                        out.append(f"adoption seq {seq}: grant {grant} is outside 0..{2 * GRANT_EACH} (money created?)")
                if isinstance(child, str):
                    parents.setdefault(child, set()).update(ps)
                    for p in ps:
                        kids.setdefault(p, set()).add(child)
            elif kind == "marriage":
                a, b = d.get("a"), d.get("b")
                if not isinstance(a, str) or not isinstance(b, str) or a == b:
                    out.append(f"marriage seq {seq}: two different people needed, got {a!r} and {b!r}")
                    continue
                if a > b:
                    out.append(f"marriage seq {seq}: ids not sorted ({a}, {b})")
                for x in (a, b):
                    if x in spouse:
                        out.append(f"marriage seq {seq}: {x} is already married to {spouse[x]}")
                if b in family(a):
                    out.append(f"marriage seq {seq}: {a} and {b} are family")
                spouse[a], spouse[b] = b, a
                for x, y in ((a, b), (b, a)):  # the spouse's parents, children and siblings: family for ever
                    in_laws.setdefault(x, set()).update(family(y) - {x})
            elif kind == "divorce":
                a, b = d.get("a"), d.get("b")
                if spouse.get(a) != b or spouse.get(b) != a:
                    out.append(f"divorce seq {seq}: {a} and {b} were not married to each other")
                    continue
                if isinstance(a, str) and isinstance(b, str) and a > b:
                    out.append(f"divorce seq {seq}: ids not sorted ({a}, {b})")
                spouse.pop(a, None)
                spouse.pop(b, None)
        return out

    def recent_ids(self, n: int = 8) -> list[str]:
        """The people of the latest marriages, divorces and adoptions, newest first: the profiles most worth scanning."""
        out: list[str] = []
        for e in sorted(self.entries, key=lambda e: e.get("seq") or 0, reverse=True):
            d = e.get("data") or {}
            for x in (d.get("child"), *(d.get("parents") or []), d.get("a"), d.get("b")):
                if isinstance(x, str) and x not in out:
                    out.append(x)
            if len(out) >= n:
                break
        return out[:n]

    def summary(self) -> dict:
        n = {k: 0 for k in KINDS}
        for e in self.entries:
            n[e["kind"]] += 1
        return {"marriages": n["marriage"], "divorces": n["divorce"], "adoptions": n["adoption"]}
