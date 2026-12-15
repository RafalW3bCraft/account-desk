"""The Exposure service: stage-1 and stage-2's rules plus stage 3's requirements, `via`,
joint-upgrade plans and reads of the past.

A request is handled in the order stage-1 §4 gives: the token, what the caller may do,
the ids in the path, the body, a repeated key, `stale_time`, then the state the request
needs. Everything that changes state commits inside one transaction together with the
idempotency record, so a retry after a restart replays the first answer.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

import versions
from store import Store

# ---- constants --------------------------------------------------------------------

PACKAGE = re.compile(r"[a-z0-9][a-z0-9-]{0,63}\Z")
IDENT = re.compile(r"[A-Za-z0-9_.:-]{1,64}\Z")
BANDS = ((90, 7), (70, 30), (40, 90), (0, 180))     # stage-1 §9: severity floor, days
EXPLOITED_FACTOR = 10                              # stage-1 §11
OVERDUE_FACTOR = 5                                 # stage-1 §11
LIMIT_DEFAULT = 100
LIMIT_MAX = 500
KEY_MAX = 200
MOST_REQUIREMENTS = 10

ROUTES = (
    ("POST", re.compile(r"/tokens\Z"), "tokens"),
    ("POST", re.compile(r"/releases\Z"), "releases"),
    ("POST", re.compile(r"/advisories\Z"), "advisories"),
    ("POST", re.compile(r"/advisories/([^/]+)/exploited\Z"), "exploited"),
    ("GET", re.compile(r"/advisories/([^/]+)\Z"), "advisory"),
    ("POST", re.compile(r"/deployments/([^/]+)/scans\Z"), "scans"),
    ("GET", re.compile(r"/deployments/([^/]+)\Z"), "deployment"),
    ("POST", re.compile(r"/deployments/([^/]+)/changes\Z"), "changes"),
    ("GET", re.compile(r"/exposures\Z"), "exposures"),
    ("POST", re.compile(r"/plans\Z"), "plans"),
    ("GET", re.compile(r"/summary\Z"), "summary"),
    ("POST", re.compile(r"/yanks\Z"), "yanks"),
    ("POST", re.compile(r"/freezes\Z"), "freezes"),
)

ALLOWED = {
    "tokens": ("ops",),
    "releases": ("feed",),
    "advisories": ("feed",),
    "exploited": ("feed",),
    "advisory": ("ops",),
    "scans": ("scanner",),
    "deployment": ("team", "ops"),
    "changes": ("ops",),
    "exposures": ("team", "ops"),
    "plans": ("ops",),
    "summary": ("ops",),
    "yanks": ("feed",),
    "freezes": ("team", "ops"),
}


class ApiError(Exception):
    """A refusal, carrying the status and code the spec names for it."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message

    @property
    def payload(self) -> dict:
        return {"error": {"code": self.code, "message": self.message}}


@dataclass(frozen=True)
class Caller:
    """A caller: its role and, for a team, its id. Idempotency keys scope to this."""

    kind: str
    ref: str = ""


# ---- validation helpers -----------------------------------------------------------

def fail(message: str):
    """Refuse the request as `422 validation_failed` (stage-1 §4)."""
    raise ApiError(422, "validation_failed", message)


def fix_by_of(opened_day: int, severity: int) -> int:
    """The fix-by day of an exposure opened on `opened_day` (stage-1 §9)."""
    return opened_day + next(days for floor, days in BANDS if severity >= floor)


def weight_of(criticality: int, severity: int, exploited_day, day: int, due: int) -> int:
    """An open exposure's weight on `day` (stage-1 §11)."""
    exploited = exploited_day is not None and exploited_day <= day
    return (criticality * severity
            * (EXPLOITED_FACTOR if exploited else 1)
            * (OVERDUE_FACTOR if day > due else 1))


def _is_int(value) -> bool:
    return type(value) is int


class ExposureService:
    """Every endpoint, over one `Store`."""

    def __init__(self, store: Store):
        self.store = store
        self._version = 0            # bumped on every state change, for the caches
        self._summary_cache = None   # ((day, version, as_of), summary)
        self._page_cache = {}        # (version, day, as_of, caller, filters) -> page
        self._requires_cache = {}    # (key, vkey) -> the release's requirements

    # ---- entry point --------------------------------------------------------------

    def handle(self, method: str, path: str, query: dict, headers, body: bytes):
        """Answer one request: `(status, payload)`, or raise `ApiError`."""
        if path == "/health":
            if method != "GET":
                raise ApiError(404, "not_found", "no such endpoint")
            return 200, {"status": "ok"}
        if path in ("/_test/reset", "/_test/import"):
            if method != "POST":
                raise ApiError(404, "not_found", "no such endpoint")
            return self.reset(body) if path == "/_test/reset" else self.import_state(body)
        if path == "/_test/export":
            if method != "GET":
                raise ApiError(404, "not_found", "no such endpoint")
            return 200, self.store.export()
        for verb, pattern, name in ROUTES:
            if verb != method:
                continue
            found = pattern.fullmatch(path)
            if found:
                return self._routed(name, found.groups(), query, headers, body)
        raise ApiError(404, "not_found", "no such endpoint")

    def _routed(self, name: str, params: tuple, query: dict, headers, body: bytes):
        caller = self._authenticate(headers)
        if caller.kind not in ALLOWED[name]:
            raise ApiError(403, "forbidden", f"a {caller.kind} caller may not do this")
        return getattr(self, f"_{name}")(caller, params, query, headers, body)

    # ---- callers (stage-1 §5) -----------------------------------------------------

    def _authenticate(self, headers) -> Caller:
        value = headers.get("Authorization") if headers is not None else None
        if not isinstance(value, str):
            raise ApiError(401, "unauthenticated", "no bearer token")
        scheme, _, token = value.partition(" ")
        token = token.strip()
        if scheme.lower() != "bearer" or not token:
            raise ApiError(401, "unauthenticated", "not a bearer token")
        row = self.store.one("SELECT kind, ref FROM tokens WHERE token=?", (token,))
        if row is None:
            raise ApiError(401, "unauthenticated", "unknown token")
        return Caller(row["kind"], row["ref"])

    # ---- reset and state transfer (stage-1 §4, §13) -------------------------------

    def reset(self, body: bytes):
        """Replace all state with the fixture in `body`."""
        doc = self._object(body)
        self._fields(doc, {"teams", "deployments", "feed_token", "scanner_token", "ops_token"},
                     {"teams", "deployments", "feed_token", "scanner_token", "ops_token"})
        teams = self._teams(doc["teams"])
        deployments = self._deployments(doc["deployments"], {t["team_id"] for t in teams})
        role_tokens = {}
        for key in ("feed_token", "scanner_token", "ops_token"):
            value = doc[key]
            if not isinstance(value, str) or not value:
                fail(f"{key} must be a non-empty string")
            role_tokens[key] = value
        tokens = [team["token"] for team in teams] + list(role_tokens.values())
        if len(set(tokens)) != len(tokens):
            fail("tokens must be unique")
        with self.store.tx():
            self.store.clear()
            for team in teams:
                self.store.run("INSERT INTO teams (team_id, token) VALUES (?, ?)",
                               (team["team_id"], team["token"]))
                self._hold_token(team["token"], "team", team["team_id"])
            for key, value in role_tokens.items():
                self._hold_token(value, key.split("_")[0], "")
            for row in deployments:
                self.store.run(
                    "INSERT INTO deployments (deployment_id, team_id, criticality, windows, "
                    "packages, last_scan_day) VALUES (?, ?, ?, ?, '{}', NULL)",
                    (row["deployment_id"], row["team_id"], row["criticality"],
                     json.dumps(row["windows"])))
                self.store.run(
                    "INSERT INTO settings (deployment_id, day, seq, criticality, windows) "
                    "VALUES (?, 0, 0, ?, ?)",
                    (row["deployment_id"], row["criticality"], json.dumps(row["windows"])))
        self._forget()
        return 204, None

    def _hold_token(self, token: str, kind: str, ref: str) -> None:
        self.store.run("INSERT INTO tokens (token, kind, ref) VALUES (?, ?, ?)",
                       (token, kind, ref))
        self.store.run("INSERT INTO tokens_seen (token) VALUES (?)", (token,))

    def _teams(self, raw) -> list[dict]:
        if not isinstance(raw, list):
            fail("teams must be a list")
        seen_ids, seen_tokens, teams = set(), set(), []
        for item in raw:
            if not isinstance(item, dict):
                fail("a team must be an object")
            self._fields(item, {"team_id", "token"}, {"team_id", "token"})
            team_id = self._ident(item["team_id"], "team_id")
            token = item["token"]
            if not isinstance(token, str) or not token:
                fail("a token must be a non-empty string")
            if team_id in seen_ids or token in seen_tokens:
                fail("teams must be unique")
            seen_ids.add(team_id)
            seen_tokens.add(token)
            teams.append({"team_id": team_id, "token": token})
        return teams

    def _deployments(self, raw, team_ids: set) -> list[dict]:
        if not isinstance(raw, list):
            fail("deployments must be a list")
        seen, rows = set(), []
        for item in raw:
            if not isinstance(item, dict):
                fail("a deployment must be an object")
            self._fields(item, {"deployment_id", "team_id", "criticality", "windows"},
                         {"deployment_id", "team_id", "criticality", "windows"})
            deployment_id = self._ident(item["deployment_id"], "deployment_id")
            team_id = self._ident(item["team_id"], "team_id")
            if team_id not in team_ids:
                fail("a deployment names a team that is not listed")
            criticality = self._int_range(item["criticality"], 1, 5, "criticality")
            windows = self._windows(item["windows"])
            if deployment_id in seen:
                fail("deployment ids must be unique")
            seen.add(deployment_id)
            rows.append({"deployment_id": deployment_id, "team_id": team_id,
                         "criticality": criticality, "windows": windows})
        return rows

    def import_state(self, body: bytes):
        """Restore a document this service, a stage-2 service or a stage-1 service exported."""
        doc = self._object(body)
        try:
            self.store.import_document(doc)
        except ValueError as exc:
            raise ApiError(422, "validation_failed", str(exc)) from None
        self._forget()
        return 204, None

    def _forget(self) -> None:
        """After state is replaced or a release is added: drop what was cached."""
        self._version += 1
        self._requires_cache.clear()

    # ---- tokens (stage-1 §5) ------------------------------------------------------

    def _tokens(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"token", "day", "role", "feed", "scanner", "team_id"},
                     {"token", "day"})
        token = doc["token"]
        if not isinstance(token, str) or not token:
            fail("token must be a non-empty string")
        day = self._day(doc["day"])
        # §5: ops gives the feed, the scanner or a team a new token — nothing else.
        targets = [key for key in ("team_id", "role", "feed", "scanner") if key in doc]
        if len(targets) != 1:
            fail("the body names exactly one caller")
        target = targets[0]
        if target == "team_id":
            kind, ref = "team", self._ident(doc["team_id"], "team_id")
        elif target == "role":
            if doc["role"] not in ("feed", "scanner"):
                fail("role is feed or scanner")
            kind, ref = doc["role"], ""
        else:
            kind, ref = target, ""
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            if kind == "team" and self.store.one(
                    "SELECT 1 FROM teams WHERE team_id=?", (ref,)) is None:
                raise ApiError(404, "not_found", f"no team {ref}")
            if self.store.one("SELECT 1 FROM tokens_seen WHERE token=?", (token,)):
                raise ApiError(409, "token_taken", "that token is or was held")
            self.store.run("DELETE FROM tokens WHERE kind=? AND ref=?", (kind, ref))
            self._hold_token(token, kind, ref)
            if kind == "team":
                self.store.run("UPDATE teams SET token=? WHERE team_id=?", (token, ref))
            self._accept_day(day)
            return 200, {"token": {"team_id": ref if kind == "team" else None, "day": day}}

        return self._idempotent(caller, "/tokens", doc, key, apply)

    # ---- releases (stage-1 §6, stage 2 ecosystems, stage 3 requirements) ----------

    def _releases(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"ecosystem", "package", "version", "requires", "day"},
                     {"package", "version", "day"})
        ecosystem = self._ecosystem(doc)
        package = self._package(doc["package"])
        version = self._version_text(doc["version"], ecosystem)
        requires = self._requires(doc.get("requires", []), ecosystem, package)
        day = self._day(doc["day"])
        key = self._key_header(headers)
        release = {"ecosystem": ecosystem, "package": package, "version": version,
                   "requires": requires, "day": day}

        def apply():
            self._stale(day)
            vkey = versions.key(ecosystem, version)
            if self.store.one("SELECT 1 FROM releases WHERE ecosystem=? AND package=? "
                              "AND vkey=?", (ecosystem, package, vkey)):
                raise ApiError(409, "already_released", f"{package} {version} is released")
            self.store.run(
                "INSERT INTO releases (ecosystem, package, version, vkey, requires, day, seq) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (ecosystem, package, version, vkey, json.dumps(requires), day,
                 self.store.next_seq()))
            self._accept_day(day)
            self._requires_cache.clear()
            return 201, {"release": release}

        return self._idempotent(caller, "/releases", doc, key, apply)

    # ---- advisories (stage-1 §7) --------------------------------------------------

    def _advisories(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"advisory_id", "ecosystem", "package", "ranges", "severity",
                           "likelihood", "day"},
                     {"advisory_id", "package", "ranges", "severity", "likelihood", "day"})
        advisory_id = self._ident(doc["advisory_id"], "advisory_id")
        ecosystem = self._ecosystem(doc)
        package = self._package(doc["package"])
        ranges = self._ranges(doc["ranges"], ecosystem)
        severity = self._int_range(doc["severity"], 0, 100, "severity")
        likelihood = self._int_range(doc["likelihood"], 0, 1000, "likelihood")
        day = self._day(doc["day"])
        key = self._key_header(headers)
        advisory = {"advisory_id": advisory_id, "ecosystem": ecosystem, "package": package,
                    "ranges": ranges, "severity": severity, "likelihood": likelihood,
                    "published_day": day, "exploited_day": None}

        def apply():
            self._stale(day)
            if self.store.one("SELECT 1 FROM advisories WHERE advisory_id=?", (advisory_id,)):
                raise ApiError(409, "already_exists", f"advisory {advisory_id} exists")
            self.store.run(
                "INSERT INTO advisories (advisory_id, ecosystem, package, ranges, severity, "
                "likelihood, published_day, exploited_day, seq) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)",
                (advisory_id, ecosystem, package, json.dumps(ranges), severity, likelihood,
                 day, self.store.next_seq()))
            self._open_on_publish(advisory)
            self._accept_day(day)
            return 201, {"advisory": advisory}

        return self._idempotent(caller, "/advisories", doc, key, apply)

    def _advisory(self, caller, params, query, headers, body):
        advisory_id = params[0]
        row = self.store.read_one(
            "SELECT advisory_id, ecosystem, package, ranges, severity, likelihood, "
            "published_day, exploited_day FROM advisories WHERE advisory_id=?",
            (advisory_id,))
        if row is None:
            raise ApiError(404, "not_found", f"no advisory {advisory_id}")
        row["ranges"] = json.loads(row["ranges"])
        return 200, {"advisory": row}

    def _exploited(self, caller, params, query, headers, body):
        advisory_id = params[0]
        self._advisory_row(advisory_id)
        doc = self._object(body)
        self._fields(doc, {"day"}, {"day"})
        day = self._day(doc["day"])
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            row = self._advisory_row(advisory_id)
            if row["exploited_day"] is not None:
                raise ApiError(409, "already_exploited", "the advisory is flagged")
            self.store.run("UPDATE advisories SET exploited_day=? WHERE advisory_id=?",
                           (day, advisory_id))
            self._accept_day(day)
            row["exploited_day"] = day
            return 200, {"advisory": row}

        return self._idempotent(caller, f"/advisories/{advisory_id}/exploited", doc, key, apply)

    def _advisory_row(self, advisory_id: str) -> dict:
        row = self.store.one(
            "SELECT advisory_id, ecosystem, package, ranges, severity, likelihood, "
            "published_day, exploited_day FROM advisories WHERE advisory_id=?",
            (advisory_id,))
        if row is None:
            raise ApiError(404, "not_found", f"no advisory {advisory_id}")
        row["ranges"] = json.loads(row["ranges"])
        return row

    # ---- deployments and scans (stage-1 §8) --------------------------------------

    def _scans(self, caller, params, query, headers, body):
        deployment_id = params[0]
        self._deployment_row(deployment_id)
        doc = self._object(body)
        self._fields(doc, {"day", "packages"}, {"day", "packages"})
        day = self._day(doc["day"])
        running = self._packages(doc["packages"])
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            for entry in running.values():
                vkey = versions.key(entry["ecosystem"], entry["version"])
                if self.store.one("SELECT 1 FROM releases WHERE ecosystem=? AND package=? "
                                  "AND vkey=?",
                                  (entry["ecosystem"], entry["package"], vkey)) is None:
                    raise ApiError(409, "unknown_release",
                                   f"{entry['package']} {entry['version']} is not released")
            packages = {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                        for entry in running.values()}
            self.store.run("UPDATE deployments SET packages=?, last_scan_day=? "
                           "WHERE deployment_id=?",
                           (json.dumps(packages), day, deployment_id))
            self.store.run("INSERT INTO scans (deployment_id, day, seq, packages) "
                           "VALUES (?, ?, ?, ?)",
                           (deployment_id, day, self.store.next_seq(),
                            json.dumps(list(running.values()))))
            self._rescan(deployment_id, day, packages)
            self._accept_day(day)
            return 200, {"deployment": self._record(deployment_id)}

        return self._idempotent(caller, f"/deployments/{deployment_id}/scans", doc, key, apply)

    def _deployment(self, caller, params, query, headers, body):
        deployment_id = params[0]
        row = self.store.read_one("SELECT team_id FROM deployments WHERE deployment_id=?",
                                  (deployment_id,))
        if row is None or (caller.kind == "team" and row["team_id"] != caller.ref):
            raise ApiError(404, "not_found", f"no deployment {deployment_id}")
        as_of = self._as_of(query)
        return 200, {"deployment": self._read_record(deployment_id, as_of)}

    def _changes(self, caller, params, query, headers, body):
        deployment_id = params[0]
        self._deployment_row(deployment_id)
        doc = self._object(body)
        self._fields(doc, {"day", "criticality", "windows"}, {"day"})
        day = self._day(doc["day"])
        if "criticality" not in doc and "windows" not in doc:
            fail("a change carries criticality, windows, or both")
        criticality = (self._int_range(doc["criticality"], 1, 5, "criticality")
                       if "criticality" in doc else None)
        windows = self._windows(doc["windows"]) if "windows" in doc else None
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            row = self._deployment_row(deployment_id)
            new_criticality = criticality if criticality is not None else row["criticality"]
            new_windows = windows if windows is not None else json.loads(row["windows"])
            self.store.run("UPDATE deployments SET criticality=?, windows=? "
                           "WHERE deployment_id=?",
                           (new_criticality, json.dumps(new_windows), deployment_id))
            self.store.run(
                "INSERT INTO settings (deployment_id, day, seq, criticality, windows) "
                "VALUES (?, ?, ?, ?, ?)",
                (deployment_id, day, self.store.next_seq(), new_criticality,
                 json.dumps(new_windows)))
            self._accept_day(day)
            return 200, {"deployment": self._record(deployment_id)}

        return self._idempotent(caller, f"/deployments/{deployment_id}/changes", doc, key, apply)

    def _deployment_row(self, deployment_id: str) -> dict:
        row = self.store.one("SELECT * FROM deployments WHERE deployment_id=?",
                             (deployment_id,))
        if row is None:
            raise ApiError(404, "not_found", f"no deployment {deployment_id}")
        return row

    def _record(self, deployment_id: str) -> dict:
        return self._record_from(self._deployment_row(deployment_id))

    def _read_record(self, deployment_id: str, as_of=None) -> dict:
        if as_of is None:
            row = self.store.read_one("SELECT * FROM deployments WHERE deployment_id=?",
                                      (deployment_id,))
            if row is None:
                raise ApiError(404, "not_found", f"no deployment {deployment_id}")
            return self._record_from(row)
        settings = self.store.read_one(
            "SELECT criticality, windows FROM settings WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, as_of))
        scan = self.store.read_one(
            "SELECT day, packages FROM scans WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, as_of))
        row = self.store.read_one("SELECT * FROM deployments WHERE deployment_id=?",
                                  (deployment_id,))
        if row is None or settings is None:
            raise ApiError(404, "not_found", f"no deployment {deployment_id}")
        packages = json.loads(scan["packages"]) if scan is not None else {}
        found = {f"{entry['ecosystem']}/{entry['package']}": entry for entry in packages}
        return {"deployment_id": deployment_id, "team_id": row["team_id"],
                "criticality": settings["criticality"],
                "windows": json.loads(settings["windows"]),
                "packages": [{"ecosystem": found[key]["ecosystem"],
                              "package": found[key]["package"],
                              "version": found[key]["version"]} for key in sorted(found)],
                "last_scan_day": scan["day"] if scan is not None else None}

    @staticmethod
    def _record_from(row: dict) -> dict:
        packages = json.loads(row["packages"])
        return {"deployment_id": row["deployment_id"], "team_id": row["team_id"],
                "criticality": row["criticality"],
                "windows": json.loads(row["windows"]),
                "packages": [{"ecosystem": key.split("/")[0],
                              "package": key.split("/")[1], "version": packages[key]}
                             for key in sorted(packages)],
                "last_scan_day": row["last_scan_day"]}

    # ---- exposures (stage-1 §9, stage 3 `via` and `as_of`) ------------------------

    def _exposures(self, caller, params, query, headers, body):
        limit = LIMIT_DEFAULT
        if "limit" in query:
            raw = query["limit"][0]
            if not re.fullmatch(r"[0-9]+", raw or ""):
                fail("limit must be an integer")
            limit = int(raw)
            if not 1 <= limit <= LIMIT_MAX:
                fail(f"limit is 1 to {LIMIT_MAX}")
        after = None
        if "after" in query:
            raw = query["after"][0]
            parts = raw.split("/") if isinstance(raw, str) else []
            if len(parts) != 2 or not all(IDENT.fullmatch(part or "") for part in parts):
                fail("after is <deployment_id>/<advisory_id>")
            after = (parts[0], parts[1])
        as_of = self._as_of(query)
        ecosystem = None
        if "ecosystem" in query:
            ecosystem = query["ecosystem"][0]
            if ecosystem not in versions.ECOSYSTEMS:
                fail("ecosystem is plain, wren, heron or crane")
        deployment_id = None
        if "deployment_id" in query:
            deployment_id = query["deployment_id"][0]
            row = self.store.read_one("SELECT team_id FROM deployments WHERE deployment_id=?",
                                      (deployment_id,))
            if row is None or (caller.kind == "team" and row["team_id"] != caller.ref):
                raise ApiError(404, "not_found", f"no deployment {deployment_id}")

        day = self._highest_read() if as_of is None else as_of
        cache_key = (self._version, day, as_of, caller.kind, caller.ref, deployment_id,
                     ecosystem, limit, after)
        if cache_key in self._page_cache:
            return 200, self._page_cache[cache_key]
        where, args = [], []
        if caller.kind == "team":
            where.append("e.deployment_id IN "
                         "(SELECT deployment_id FROM deployments WHERE team_id=?)")
            args.append(caller.ref)
        if deployment_id is not None:
            where.append("e.deployment_id=?")
            args.append(deployment_id)
        if ecosystem is not None:
            where.append("e.ecosystem=?")
            args.append(ecosystem)
        if after is not None:
            where.append("(e.deployment_id > ? OR (e.deployment_id = ? AND e.advisory_id > ?))")
            args += [after[0], after[0], after[1]]
        if as_of is None:
            where.append("e.closed_day IS NULL")
        else:
            where.append("e.opened_day<=? AND (e.closed_day IS NULL OR e.closed_day>?)")
            args += [as_of, as_of]
        rows = self.store.read(
            "SELECT e.deployment_id, e.advisory_id, e.ecosystem, e.package, e.version, "
            "e.opened_day, e.fix_by, a.severity, a.exploited_day "
            "FROM exposures e JOIN advisories a ON a.advisory_id = e.advisory_id "
            + ("WHERE " + " AND ".join(where))
            + " ORDER BY e.deployment_id, e.advisory_id LIMIT ?",
            (*args, limit + 1))
        page, has_more = rows[:limit], len(rows) > limit
        deployments = {row["deployment_id"] for row in page}
        context = {}
        for deployment_id in deployments:
            if as_of is None:
                context[deployment_id] = (None, None, self._via_for(deployment_id))
            else:
                _, packages = self._scan_at(deployment_id, as_of)
                context[deployment_id] = (None, packages,
                                          self._tops_of(packages) if packages else {})
        payload = {"exposures": [self._shown(row, day, as_of, context) for row in page],
                   "has_more": has_more}
        if len(self._page_cache) > 16:
            self._page_cache.clear()
        self._page_cache[cache_key] = payload
        return 200, payload

    def _shown(self, row: dict, day: int, as_of, context: dict) -> dict:
        key = f"{row['ecosystem']}/{row['package']}"
        _, packages, tops = context[row["deployment_id"]]
        if as_of is None:
            version, via = row["version"], tops.get(key, [])
        else:
            version = (packages or {}).get(key, row["version"])
            via = tops.get(key, [])
        return {"deployment_id": row["deployment_id"], "advisory_id": row["advisory_id"],
                "ecosystem": row["ecosystem"], "package": row["package"],
                "version": version, "via": via,
                "opened_day": row["opened_day"], "fix_by": row["fix_by"],
                "exploited": row["exploited_day"] is not None
                and (as_of is None or row["exploited_day"] <= as_of),
                "overdue": day > row["fix_by"]}

    def _via_for(self, deployment_id: str) -> dict:
        row = self.store.read_one("SELECT packages FROM deployments WHERE deployment_id=?",
                                  (deployment_id,))
        return self._tops_of(json.loads(row["packages"]) if row else {})

    def _scan_at(self, deployment_id: str, day: int):
        row = self.store.read_one(
            "SELECT day, packages FROM scans WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day))
        if row is None:
            return None, {}
        return row["day"], {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                            for entry in json.loads(row["packages"])}

    # ---- requirements and top-level packages (stage 3) ----------------------------

    def _requires_of(self, key: str, version: str) -> list[dict]:
        """What the release of `key` that `version` is the same version as requires."""
        ecosystem = key.split("/")[0]
        vkey = versions.key(ecosystem, version)
        cached = self._requires_cache.get((key, vkey))
        if cached is None:
            row = self.store.read_one(
                "SELECT requires FROM releases WHERE ecosystem=? AND package=? AND vkey=?",
                (ecosystem, key.split("/", 1)[1], vkey))
            cached = json.loads(row["requires"]) if row is not None else []
            self._requires_cache[(key, vkey)] = cached
        return cached

    def _tops_of(self, packages: dict) -> dict:
        """For each package the deployment runs, the top-level packages that reach it."""
        edges, requirements = {}, {}
        for key, version in packages.items():
            ecosystem = key.split("/")[0]
            found = [(f"{ecosystem}/{requirement['package']}", requirement["range"])
                     for requirement in self._requires_of(key, version)]
            requirements[key] = found
            edges[key] = [dep for dep, _ in found if dep in packages]
        required = {dep for found in edges.values() for dep in found}
        via: dict[str, set] = {key: set() for key in packages}
        for top in sorted(set(packages) - required):
            seen, stack = set(), [top]
            while stack:
                key = stack.pop()
                if key not in seen:
                    seen.add(key)
                    via[key].add(top.split("/")[1])
                    stack.extend(edges[key])
        return {key: sorted(names) for key, names in via.items()}

    # ---- plans (stage-1 §10, stage 2 "Plans", stage 3 "Plans") -------------------

    def _plans(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"day", "slots"}, {"day", "slots"})
        day = self._day(doc["day"])
        slots = self._int_range(doc["slots"], 0, 1000, "slots")
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            if self.store.one("SELECT 1 FROM plans WHERE day=?", (day,)):
                raise ApiError(409, "already_planned", f"day {day} already has a plan")
            upgrades = self._compute_plan(day, slots)
            self.store.run("INSERT INTO plans (day, slots, upgrades, seq) "
                           "VALUES (?, ?, ?, ?)",
                           (day, slots, json.dumps(upgrades), self.store.next_seq()))
            self._accept_day(day)
            return 201, {"plan": {"day": day, "slots": slots, "upgrades": upgrades}}

        return self._idempotent(caller, "/plans", doc, key, apply)

    def _compute_plan(self, day: int, slots: int) -> list[dict]:
        """Rules 3 and 4 of stage-1 §1 as stage 3 changes them.

        A deployment's upgrades land together, so adding one is allowed only when every
        requirement of and on the packages it moves still holds. A walk adds the oldest
        closing version that is allowed; when it adds nothing, a set of one deployment's
        upgrades that closes an exposure is added instead, and the walk resumes.
        """
        if slots <= 0:
            return []
        deployments = self.store.all(
            "SELECT deployment_id, packages, criticality, windows FROM deployments")
        running = {row["deployment_id"]: json.loads(row["packages"]) for row in deployments}
        criticality = {row["deployment_id"]: row["criticality"] for row in deployments}
        windows = {row["deployment_id"]: json.loads(row["windows"]) for row in deployments}
        frozen = {row["deployment_id"] for row in self.store.all(
            "SELECT DISTINCT deployment_id FROM freezes "
            "WHERE from_day<=? AND until_day>=?", (day, day))}
        advisories = {row["advisory_id"]: {**row, "ranges": json.loads(row["ranges"])}
                      for row in self.store.all(
                          "SELECT advisory_id, ecosystem, package, ranges, severity, "
                          "exploited_day FROM advisories")}
        releases: dict[str, list[tuple[str, str, tuple]]] = {}
        requires: dict[tuple[str, str], list[dict]] = {}
        for row in self.store.all(
                "SELECT ecosystem, package, version, vkey, requires FROM releases"):
            pair = f"{row['ecosystem']}/{row['package']}"
            releases.setdefault(pair, []).append(
                (row["vkey"], row["version"], versions.order(row["ecosystem"],
                                                             row["version"])))
            requires[(pair, row["vkey"])] = json.loads(row["requires"])
        for pair in releases:
            releases[pair].sort(key=lambda entry: entry[2])
        yanked = {(f"{row['ecosystem']}/{row['package']}", row["vkey"])
                  for row in self.store.all("SELECT ecosystem, package, vkey FROM yanks")}
        needs_cache: dict[tuple[str, str], list[tuple[str, dict]]] = {}

        def needs(key: str, version: str):
            marker = (key, version)
            found = needs_cache.get(marker)
            if found is None:
                ecosystem = key.split("/")[0]
                vkey = versions.key(ecosystem, version)
                found = [(f"{ecosystem}/{requirement['package']}", requirement["range"])
                         for requirement in requires.get((key, vkey), ())]
                needs_cache[marker] = found
            return found

        def holds(dep: str, version, wanted: dict) -> bool:
            if version is None:
                return False
            ecosystem = dep.split("/")[0]
            at = versions.order(ecosystem, version)
            low, high = wanted["introduced"], wanted["fixed"]
            return (low is None or at >= versions.order(ecosystem, low)) \
                and (high is None or at < versions.order(ecosystem, high))

        # What each deployment's requirements look like while it runs what it runs.
        running_needs = {deployment_id: {key: needs(key, version)
                                         for key, version in packages.items()}
                         for deployment_id, packages in running.items()}
        users: dict[str, dict[str, list]] = {}
        for deployment_id, found in running_needs.items():
            by_dep: dict[str, list] = {}
            for package, wanted_list in found.items():
                for dep, wanted in wanted_list:
                    by_dep.setdefault(dep, []).append((package, wanted))
            users[deployment_id] = by_dep
        has_requirements = {deployment_id: any(found.values())
                            for deployment_id, found in running_needs.items()}
        at_orders = {deployment_id: {key: versions.order(key.split("/")[0], version)
                                     for key, version in packages.items()}
                     for deployment_id, packages in running.items()}

        def broken_for(deployment_id: str, extra: dict, done: dict):
            """The first requirement of or on a moved package that would not hold."""
            applied = dict(running[deployment_id])
            applied.update(done)
            applied.update(extra)
            moved = set(done) | set(extra)
            for key in moved:
                version = applied.get(key)
                if version is None:
                    continue
                for dep, wanted in needs(key, version):
                    if not holds(dep, applied.get(dep), wanted):
                        return key, version, dep, wanted
            for dep in moved:
                for package, wanted in users[deployment_id].get(dep, ()):
                    if package in moved:
                        continue
                    if not holds(dep, applied.get(dep), wanted):
                        return package, applied.get(package), dep, wanted
            return None

        open_by_pair: dict[tuple[str, str], list[str]] = {}
        candidates = []
        for row in self.store.all(
                "SELECT deployment_id, advisory_id, ecosystem, package, version, fix_by "
                "FROM exposures WHERE closed_day IS NULL"):
            deployment_id = row["deployment_id"]
            key = f"{row['ecosystem']}/{row['package']}"
            if deployment_id in frozen or day % 7 not in windows[deployment_id]:
                continue
            current = running[deployment_id].get(key)
            if current is None:
                continue
            advisory = advisories[row["advisory_id"]]
            open_by_pair.setdefault((deployment_id, key), []).append(row["advisory_id"])
            at = at_orders[deployment_id][key]
            targets = [(vkey, text) for vkey, text, ordv in releases.get(key, ())
                       if ordv > at and (key, vkey) not in yanked
                       and not versions.inside(key.split("/")[0], text, advisory["ranges"])]
            if not targets:
                continue
            weight = weight_of(criticality[deployment_id], advisory["severity"],
                               advisory["exploited_day"], day, row["fix_by"])
            candidates.append((-weight, deployment_id, row["advisory_id"], key, targets))
        candidates.sort()

        plan: dict[tuple[str, str], str] = {}          # (deployment, key) -> version
        per_deployment: dict[str, dict[str, str]] = {}
        groups: dict[str, dict[str, str]] = {}          # key -> vkey -> version in a slot
        used = 0

        def cost_of(key: str, version: str) -> int:
            if key.startswith("plain/"):
                return 1
            return 0 if versions.key(key.split("/")[0], version) in groups.get(key, {}) else 1

        epochs: dict = {}

        def add(deployment_id: str, key: str, version: str) -> None:
            nonlocal used
            used += cost_of(key, version)
            plan[(deployment_id, key)] = version
            per_deployment.setdefault(deployment_id, {})[key] = version
            epochs[deployment_id] = epochs.get(deployment_id, 0) + 1
            if not key.startswith("plain/"):
                groups.setdefault(key, {})[versions.key(key.split("/")[0], version)] = version

        def search_memo() -> dict:
            return {}

        def closing_set(deployment_id: str, key: str, targets, done: dict, memo: dict,
                        epoch: int):
            """A set of one deployment's upgrades, allowed together, that closes `key`."""
            if not has_requirements[deployment_id]:
                for _, version in targets:
                    if not needs(key, version):
                        return {key: version}

            def newer(package: str):
                if package not in running[deployment_id] or package in done:
                    return []
                at = at_orders[deployment_id][package]
                return [(vkey, text) for vkey, text, ordv in releases.get(package, ())
                        if ordv > at and (package, vkey) not in yanked]

            def search(chosen: dict):
                marker = (deployment_id, epoch, frozenset(chosen.items()))
                if marker in memo:
                    return memo[marker]
                total, fresh = used, set()
                for package, version in chosen.items():
                    if package.startswith("plain/"):
                        total += 1
                    else:
                        group = versions.key(package.split("/")[0], version)
                        if group not in groups.get(package, {}) and (package, group) not in fresh:
                            fresh.add((package, group))
                            total += 1
                result = None
                if total <= slots:
                    problem = broken_for(deployment_id, chosen, done)
                    if problem is None:
                        result = dict(chosen)
                    else:
                        holder, _, dep, wanted = problem
                        options = [(dep, text) for _, text in newer(dep)
                                   if dep not in chosen and holds(dep, text, wanted)]
                        options += [(holder, text) for _, text in newer(holder)
                                    if holder not in chosen]
                        for package, text in options:
                            result = search({**chosen, package: text})
                            if result:
                                break
                memo[marker] = result
                return result

            for _, version in targets:
                found = search({key: version})
                if found:
                    return found
            return None

        memo: dict = {}
        valid: dict = {}
        changed = True
        while changed:
            changed = False
            for _, deployment_id, advisory_id, key, targets in candidates:
                if (deployment_id, key) in plan:
                    continue
                done = per_deployment.get(deployment_id, {})
                fast = not has_requirements[deployment_id] and not done
                epoch = epochs.get(deployment_id, 0)
                room = slots - used
                in_group = groups.get(key, {})
                for vkey, version in targets:
                    if room <= 0 and (key.startswith("plain/") or vkey not in in_group):
                        continue
                    # The release being moved to may require something the deployment
                    # does not run, so "no requirements now" is not enough.
                    if not fast or needs(key, version):
                        marker = (deployment_id, epoch, key, vkey)
                        allowed = valid.get(marker)
                        if allowed is None:
                            allowed = broken_for(deployment_id, {key: version},
                                                 done) is None
                            valid[marker] = allowed
                        if not allowed:
                            continue
                    add(deployment_id, key, version)
                    changed = True
                    break
            if changed or used >= slots:
                continue
            for _, deployment_id, _, key, targets in candidates:
                if (deployment_id, key) in plan:
                    continue
                found = closing_set(deployment_id, key, targets,
                                    per_deployment.get(deployment_id, {}), memo,
                                    epochs.get(deployment_id, 0))
                if found:
                    for package, version in found.items():
                        add(deployment_id, package, version)
                    changed = True
                    break
        return [{"deployment_id": deployment_id, "ecosystem": key.split("/")[0],
                 "package": key.split("/")[1], "version": version}
                for (deployment_id, key), version in plan.items()]

    # ---- summary (stage-1 §11, stage 3 `as_of`) ----------------------------------

    def _summary(self, caller, params, query, headers, body):
        as_of = self._as_of(query)
        with self.store.held():
            day = self._highest() if as_of is None else as_of
            key = (day, self._version, as_of)
            if self._summary_cache is not None and self._summary_cache[0] == key:
                return 200, self._summary_cache[1]
            if as_of is None:
                rows = self.store.all(
                    "SELECT e.fix_by, a.severity, a.exploited_day, d.criticality "
                    "FROM exposures e "
                    "JOIN advisories a ON a.advisory_id = e.advisory_id "
                    "JOIN deployments d ON d.deployment_id = e.deployment_id "
                    "WHERE e.closed_day IS NULL")
            else:
                rows = self.store.all(
                    "SELECT e.deployment_id, e.fix_by, a.severity, a.exploited_day "
                    "FROM exposures e JOIN advisories a ON a.advisory_id = e.advisory_id "
                    "WHERE e.opened_day<=? AND (e.closed_day IS NULL OR e.closed_day>?)",
                    (as_of, as_of))
                criticality = {}
                for row in rows:
                    deployment_id = row["deployment_id"]
                    if deployment_id not in criticality:
                        settings = self.store.one(
                            "SELECT criticality FROM settings WHERE deployment_id=? AND day<=? "
                            "ORDER BY day DESC, seq DESC LIMIT 1",
                            (deployment_id, as_of))
                        criticality[deployment_id] = settings["criticality"] \
                            if settings else 1
                    row["criticality"] = criticality[deployment_id]
            risk = sum(weight_of(row["criticality"], row["severity"],
                                 row["exploited_day"], day, row["fix_by"]) for row in rows)
            payload = {"day": day, "open_exposures": len(rows),
                       "overdue": sum(1 for row in rows if day > row["fix_by"]),
                       "exploited_open": sum(1 for row in rows
                                             if row["exploited_day"] is not None
                                             and (as_of is None
                                                  or row["exploited_day"] <= as_of)),
                       "risk": risk}
            self._summary_cache = (key, payload)
            return 200, payload

    # ---- yanks and freezes (stage 2) ---------------------------------------------

    def _yanks(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"ecosystem", "package", "version", "day"},
                     {"package", "version", "day"})
        ecosystem = self._ecosystem(doc)
        package = self._package(doc["package"])
        version = self._version_text(doc["version"], ecosystem)
        day = self._day(doc["day"])
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            vkey = versions.key(ecosystem, version)
            release = self.store.one(
                "SELECT version FROM releases WHERE ecosystem=? AND package=? AND vkey=?",
                (ecosystem, package, vkey))
            if release is None:
                raise ApiError(409, "unknown_release", f"{package} {version} is not released")
            if self.store.one("SELECT 1 FROM yanks WHERE ecosystem=? AND package=? AND vkey=?",
                              (ecosystem, package, vkey)):
                raise ApiError(409, "already_yanked", f"{package} {version} is yanked")
            self.store.run("INSERT INTO yanks (ecosystem, package, vkey, version, day, seq) "
                           "VALUES (?, ?, ?, ?, ?, ?)",
                           (ecosystem, package, vkey, release["version"], day,
                            self.store.next_seq()))
            self._accept_day(day)
            return 200, {"yank": {"ecosystem": ecosystem, "package": package,
                                  "version": release["version"], "day": day}}

        return self._idempotent(caller, "/yanks", doc, key, apply)

    def _freezes(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"deployment_id", "from", "until", "day"},
                     {"deployment_id", "from", "until", "day"})
        deployment_id = self._ident(doc["deployment_id"], "deployment_id")
        day = self._day(doc["day"])
        start = self._day(doc["from"])
        until = self._day(doc["until"])
        if start < day:
            fail("from is at least day")
        if until < start:
            fail("until is at least from")
        key = self._key_header(headers)

        def apply():
            self._stale(day)
            row = self._deployment_row(deployment_id)
            if caller.kind == "team" and row["team_id"] != caller.ref:
                raise ApiError(404, "not_found", f"no deployment {deployment_id}")
            self.store.run("INSERT INTO freezes (deployment_id, from_day, until_day, day, seq) "
                           "VALUES (?, ?, ?, ?, ?)",
                           (deployment_id, start, until, day, self.store.next_seq()))
            self._accept_day(day)
            return 201, {"freeze": {"deployment_id": deployment_id, "from": start,
                                    "until": until, "day": day}}

        return self._idempotent(caller, "/freezes", doc, key, apply)

    # ---- exposure bookkeeping -----------------------------------------------------

    def _rescan(self, deployment_id: str, day: int, running: dict) -> None:
        """Open and close exposures for a scan: what runs is what the latest scan said."""
        advisories, by_pair = {}, {}
        if running:
            where = " OR ".join("(ecosystem=? AND package=?)" for _ in running)
            args = [part for key in running for part in key.split("/", 1)]
            for row in self.store.all(
                    "SELECT advisory_id, ecosystem, package, ranges, severity, published_day "
                    f"FROM advisories WHERE {where}", tuple(args)):
                row["ranges"] = json.loads(row["ranges"])
                advisories[row["advisory_id"]] = row
                by_pair.setdefault(f"{row['ecosystem']}/{row['package']}", []).append(row)
        kept = set()
        for exposure in self.store.all(
                "SELECT advisory_id, ecosystem, package, version FROM exposures "
                "WHERE deployment_id=? AND closed_day IS NULL", (deployment_id,)):
            advisory = advisories.get(exposure["advisory_id"])
            current = running.get(f"{exposure['ecosystem']}/{exposure['package']}")
            if advisory is not None and current is not None \
                    and versions.inside(exposure["ecosystem"], current, advisory["ranges"]):
                kept.add(exposure["advisory_id"])
                if current != exposure["version"]:
                    self.store.run(
                        "UPDATE exposures SET version=? WHERE deployment_id=? "
                        "AND advisory_id=? AND closed_day IS NULL",
                        (current, deployment_id, exposure["advisory_id"]))
            else:
                self.store.run(
                    "UPDATE exposures SET closed_day=? WHERE deployment_id=? "
                    "AND advisory_id=? AND closed_day IS NULL",
                    (day, deployment_id, exposure["advisory_id"]))
        for pair, current in running.items():
            for advisory in by_pair.get(pair, ()):
                if advisory["advisory_id"] in kept:
                    continue
                if versions.inside(advisory["ecosystem"], current, advisory["ranges"]):
                    self._open_exposure(deployment_id, advisory, day, current)

    def _open_on_publish(self, advisory: dict) -> None:
        """An advisory opens exposures on every deployment already running a covered version."""
        pair = f"{advisory['ecosystem']}/{advisory['package']}"
        for row in self.store.all("SELECT deployment_id, packages, last_scan_day FROM deployments"):
            packages = json.loads(row["packages"])
            version = packages.get(pair)
            if version is None or not versions.inside(advisory["ecosystem"], version,
                                                      advisory["ranges"]):
                continue
            if self.store.one("SELECT 1 FROM exposures WHERE deployment_id=? AND advisory_id=? "
                              "AND closed_day IS NULL",
                              (row["deployment_id"], advisory["advisory_id"])):
                continue
            self._open_exposure(row["deployment_id"], advisory,
                                row["last_scan_day"] if row["last_scan_day"] is not None
                                else advisory["published_day"], version)

    def _open_exposure(self, deployment_id: str, advisory: dict, day: int,
                       version: str) -> None:
        opened = max(day, advisory["published_day"])
        self.store.run(
            "INSERT INTO exposures (deployment_id, advisory_id, ecosystem, package, version, "
            "opened_day, fix_by, closed_day) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
            (deployment_id, advisory["advisory_id"], advisory["ecosystem"],
             advisory["package"], version, opened, fix_by_of(opened, advisory["severity"])))

    # ---- days and retries (stage-1 §3, §12) --------------------------------------

    def _highest(self) -> int:
        return self.store.meta_int("highest_day")

    def _highest_read(self) -> int:
        row = self.store.read_one("SELECT value FROM meta WHERE key='highest_day'")
        return int(row["value"]) if row else 0

    def _as_of(self, query: dict):
        """The `as_of` day, or None: a day from the floor to the highest accepted one."""
        if "as_of" not in query:
            return None
        raw = query["as_of"][0]
        if not re.fullmatch(r"[0-9]+", raw or ""):
            fail("as_of must be a day")
        value = int(raw)
        highest = self._highest_read()
        floor_row = self.store.read_one("SELECT value FROM meta WHERE key='as_of_floor'")
        floor = int(floor_row["value"]) if floor_row is not None else 0
        if value > highest or value < floor:
            fail("as_of is a day from the imported state to the highest accepted day")
        return value

    def _stale(self, day: int) -> None:
        if day < self._highest():
            raise ApiError(409, "stale_time", f"day {day} is behind {self._highest()}")

    def _accept_day(self, day: int) -> None:
        if day > self._highest():
            self.store.meta_set("highest_day", day)

    def _idempotent(self, caller: Caller, path: str, doc: dict, key: str, apply):
        """Replay the first answer for a repeated key, or run `apply` once (stage-1 §12)."""
        canonical = json.dumps(doc, sort_keys=True, separators=(",", ":"))
        with self.store.tx():
            row = self.store.one(
                "SELECT path, body, status, response FROM idempotency "
                "WHERE kind=? AND ref=? AND key=?", (caller.kind, caller.ref, key))
            if row is not None:
                if row["path"] != path or row["body"] != canonical:
                    raise ApiError(409, "idempotency_key_reuse",
                                   "that key was used for another request")
                return row["status"], json.loads(row["response"])
            try:
                status, payload = apply()
            except ApiError as exc:
                status, payload = exc.status, exc.payload
            self.store.run(
                "INSERT INTO idempotency (kind, ref, key, path, body, status, response) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (caller.kind, caller.ref, key, path, canonical, status,
                 json.dumps(payload)))
            self._version += 1
            return status, payload

    # ---- request fields ----------------------------------------------------------

    def _key_header(self, headers) -> str:
        value = headers.get("Idempotency-Key") if headers is not None else None
        if not isinstance(value, str) or not 1 <= len(value) <= KEY_MAX:
            fail(f"an Idempotency-Key of 1 to {KEY_MAX} characters is required")
        return value

    def _object(self, body: bytes) -> dict:
        try:
            doc = json.loads(body.decode("utf-8")) if body else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            fail("the body is not JSON")
        if not isinstance(doc, dict):
            fail("the body is not a JSON object")
        return doc

    @staticmethod
    def _fields(doc: dict, allowed: set, required: set) -> None:
        extra = set(doc) - allowed
        if extra:
            fail(f"unknown field {sorted(extra)[0]}")
        missing = required - set(doc)
        if missing:
            fail(f"missing field {sorted(missing)[0]}")

    def _day(self, value) -> int:
        if not _is_int(value) or value < 0:
            fail("day must be an integer of 0 or more")
        return value

    def _int_range(self, value, low: int, high: int, name: str) -> int:
        if not _is_int(value) or not low <= value <= high:
            fail(f"{name} must be an integer from {low} to {high}")
        return value

    def _ident(self, value, name: str) -> str:
        if not isinstance(value, str) or not IDENT.fullmatch(value):
            fail(f"{name} is not a valid id")
        return value

    def _package(self, value) -> str:
        if not isinstance(value, str) or not PACKAGE.fullmatch(value):
            fail("package is not a valid package name")
        return value

    def _ecosystem(self, doc: dict) -> str:
        if "ecosystem" not in doc:
            return "plain"
        value = doc["ecosystem"]
        if not isinstance(value, str) or value not in versions.ECOSYSTEMS:
            fail("ecosystem is plain, wren, heron or crane")
        return value

    def _version_text(self, value, ecosystem: str) -> str:
        try:
            versions.order(ecosystem, value)
        except ValueError:
            fail(f"version is not a version of {ecosystem}")
        return value

    def _windows(self, value) -> list[int]:
        if not isinstance(value, list) or not value:
            fail("windows must be a non-empty list")
        if not all(_is_int(day) and 0 <= day <= 6 for day in value):
            fail("windows are integers from 0 to 6")
        if len(set(value)) != len(value):
            fail("windows must be distinct")
        return list(value)

    def _packages(self, value) -> dict[str, dict]:
        if not isinstance(value, list):
            fail("packages must be a list")
        running: dict[str, dict] = {}
        for item in value:
            if not isinstance(item, dict):
                fail("a package must be an object")
            self._fields(item, {"ecosystem", "package", "version"},
                         {"package", "version"})
            ecosystem = self._ecosystem(item)
            package = self._package(item["package"])
            version = self._version_text(item["version"], ecosystem)
            pair = f"{ecosystem}/{package}"
            if pair in running:
                fail("a package is listed twice")
            running[pair] = {"ecosystem": ecosystem, "package": package,
                             "version": version}
        return running

    def _ranges(self, value, ecosystem: str) -> list[dict]:
        if not isinstance(value, list) or not 1 <= len(value) <= 10:
            fail("ranges holds 1 to 10 ranges")
        ranges = []
        for item in value:
            if not isinstance(item, dict):
                fail("a range must be an object")
            self._fields(item, {"introduced", "fixed"}, {"introduced", "fixed"})
            ranges.append(self._range(item, ecosystem))
        return ranges

    def _range(self, item: dict, ecosystem: str) -> dict:
        introduced, fixed = item["introduced"], item["fixed"]
        if introduced is not None:
            self._version_text(introduced, ecosystem)
        if fixed is not None:
            self._version_text(fixed, ecosystem)
        if introduced is not None and fixed is not None \
                and versions.order(ecosystem, introduced) >= versions.order(ecosystem, fixed):
            fail("introduced is older than fixed")
        return {"introduced": introduced, "fixed": fixed}

    def _requires(self, value, ecosystem: str, own: str) -> list[dict]:
        """A release's `requires`: up to ten other packages of its ecosystem."""
        if not isinstance(value, list):
            fail("requires must be a list")
        if len(value) > MOST_REQUIREMENTS:
            fail(f"requires holds at most {MOST_REQUIREMENTS} requirements")
        seen, requires = set(), []
        for item in value:
            if not isinstance(item, dict):
                fail("a requirement must be an object")
            self._fields(item, {"package", "range"}, {"package", "range"})
            package = self._package(item["package"])
            if package == own:
                fail("a release cannot require its own package")
            if package in seen:
                fail("a release requires a package twice")
            seen.add(package)
            bounds = item["range"]
            if not isinstance(bounds, dict):
                fail("a requirement's range must be an object")
            self._fields(bounds, {"introduced", "fixed"}, {"introduced", "fixed"})
            requires.append({"package": package, "range": self._range(bounds, ecosystem)})
        return requires
