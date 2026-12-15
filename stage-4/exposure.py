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
LATE_DAYS = 14

ROUTES = (
    ("POST", re.compile(r"/tokens\Z"), "tokens"),
    ("POST", re.compile(r"/releases\Z"), "releases"),
    ("POST", re.compile(r"/advisories\Z"), "advisories"),
    ("POST", re.compile(r"/advisories/([^/]+)/exploited\Z"), "exploited"),
    ("POST", re.compile(r"/advisories/([^/]+)/amendments\Z"), "amendments"),
    ("POST", re.compile(r"/advisories/([^/]+)/withdrawal\Z"), "withdrawal"),
    ("GET", re.compile(r"/advisories/([^/]+)\Z"), "advisory"),
    ("POST", re.compile(r"/deployments/([^/]+)/scans\Z"), "scans"),
    ("GET", re.compile(r"/deployments/([^/]+)\Z"), "deployment"),
    ("POST", re.compile(r"/deployments/([^/]+)/changes\Z"), "changes"),
    ("GET", re.compile(r"/exposures\Z"), "exposures"),
    ("POST", re.compile(r"/plans\Z"), "plans"),
    ("GET", re.compile(r"/summary\Z"), "summary"),
    ("POST", re.compile(r"/yanks\Z"), "yanks"),
    ("POST", re.compile(r"/freezes\Z"), "freezes"),
    ("POST", re.compile(r"/acceptances\Z"), "acceptances"),
)

ALLOWED = {
    "tokens": ("ops",),
    "releases": ("feed",),
    "advisories": ("feed",),
    "exploited": ("feed",),
    "amendments": ("feed",),
    "withdrawal": ("feed",),
    "advisory": ("ops",),
    "scans": ("scanner",),
    "deployment": ("team", "ops"),
    "changes": ("ops",),
    "exposures": ("team", "ops"),
    "plans": ("ops",),
    "summary": ("ops",),
    "yanks": ("feed",),
    "freezes": ("team", "ops"),
    "acceptances": ("team", "ops"),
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
        self._summary_cache = None   # ((day, as_of, known, version), summary)
        self._page_cache = {}        # (version, day, as_of, known, caller, filters) -> page
        self._requires_cache = {}    # (key, vkey) -> the release's requirements
        self._derived: dict = {}     # cut -> episodes derived from the request prefix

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
        """Restore a document from this service or any earlier stage."""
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
        self._derived.clear()

    # ---- tokens (stage-1 §5) ------------------------------------------------------

    def _tokens(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"token", "day", "role", "feed", "scanner", "team_id"},
                     {"token", "day"})
        token = doc["token"]
        if not isinstance(token, str) or not token:
            fail("token must be a non-empty string")
        day = self._day(doc["day"])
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

        def apply(seq):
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
            self._accept_day(day, seq)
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

        def apply(seq):
            self._stale(day)
            vkey = versions.key(ecosystem, version)
            if self.store.one("SELECT 1 FROM releases WHERE ecosystem=? AND package=? "
                              "AND vkey=?", (ecosystem, package, vkey)):
                raise ApiError(409, "already_released", f"{package} {version} is released")
            self.store.run(
                "INSERT INTO releases (ecosystem, package, version, vkey, requires, day, seq) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (ecosystem, package, version, vkey, json.dumps(requires), day, seq))
            self._accept_day(day, seq)
            self._requires_cache.clear()
            return 201, {"release": release}

        return self._idempotent(caller, "/releases", doc, key, apply)

    # ---- advisories (stage-1 §7, stage 4 amendments and withdrawals) --------------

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

        def apply(seq):
            self._stale(day)
            if self.store.one("SELECT 1 FROM advisories WHERE advisory_id=?", (advisory_id,)):
                raise ApiError(409, "already_exists", f"advisory {advisory_id} exists")
            self.store.run(
                "INSERT INTO advisories (advisory_id, ecosystem, package, ranges, severity, "
                "likelihood, published_day, exploited_day, exploited_seq, amended_day, "
                "withdrawn_day, withdrawn_seq, seq) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)",
                (advisory_id, ecosystem, package, json.dumps(ranges), severity, likelihood,
                 day, seq))
            self.store.run("INSERT INTO advisory_revisions (advisory_id, day, seq, ranges, "
                           "severity) VALUES (?, ?, ?, ?, ?)",
                           (advisory_id, day, seq, json.dumps(ranges), severity))
            self._moment_scan_on_publish(ecosystem, package, day, seq)
            self._accept_day(day, seq)
            return 201, {"advisory": self._advisory_row(advisory_id)}

        return self._idempotent(caller, "/advisories", doc, key, apply)

    def _advisory(self, caller, params, query, headers, body):
        return 200, {"advisory": self._advisory_row(params[0])}

    def _amendments(self, caller, params, query, headers, body):
        advisory_id = params[0]
        self._advisory_row(advisory_id)
        doc = self._object(body)
        self._fields(doc, {"day", "ranges", "severity"}, {"day"})
        day = self._day(doc["day"])
        if "ranges" not in doc and "severity" not in doc:
            fail("an amendment carries ranges, severity, or both")
        row = self._advisory_row(advisory_id)
        ranges = self._ranges(doc["ranges"], row["ecosystem"]) \
            if "ranges" in doc else None
        severity = self._int_range(doc["severity"], 0, 100, "severity") \
            if "severity" in doc else None
        key = self._key_header(headers)

        def apply(seq):
            self._stale(day)
            row = self._advisory_row(advisory_id)
            if row["withdrawn_day"] is not None:
                raise ApiError(409, "withdrawn", f"advisory {advisory_id} is withdrawn")
            new_ranges = ranges if ranges is not None else row["ranges"]
            new_severity = severity if severity is not None else row["severity"]
            self.store.run("UPDATE advisories SET ranges=?, severity=?, amended_day=? "
                           "WHERE advisory_id=?",
                           (json.dumps(new_ranges), new_severity, day, advisory_id))
            self.store.run("INSERT INTO advisory_revisions (advisory_id, day, seq, ranges, "
                           "severity) VALUES (?, ?, ?, ?, ?)",
                           (advisory_id, day, seq, json.dumps(new_ranges), new_severity))
            self._retell(row, day, seq)
            self._accept_day(day, seq)
            return 200, {"advisory": self._advisory_row(advisory_id)}

        return self._idempotent(caller, f"/advisories/{advisory_id}/amendments", doc, key,
                                apply)

    def _withdrawal(self, caller, params, query, headers, body):
        advisory_id = params[0]
        self._advisory_row(advisory_id)
        doc = self._object(body)
        self._fields(doc, {"day"}, {"day"})
        day = self._day(doc["day"])
        key = self._key_header(headers)

        def apply(seq):
            self._stale(day)
            row = self._advisory_row(advisory_id)
            if row["withdrawn_day"] is not None:
                raise ApiError(409, "withdrawn", f"advisory {advisory_id} is withdrawn")
            self.store.run("UPDATE advisories SET withdrawn_day=?, withdrawn_seq=? "
                           "WHERE advisory_id=?", (day, seq, advisory_id))
            self._retell(row, day, seq)
            self._accept_day(day, seq)
            return 200, {"advisory": self._advisory_row(advisory_id)}

        return self._idempotent(caller, f"/advisories/{advisory_id}/withdrawal", doc, key,
                                apply)

    def _exploited(self, caller, params, query, headers, body):
        advisory_id = params[0]
        self._advisory_row(advisory_id)
        doc = self._object(body)
        self._fields(doc, {"day", "since"}, {"day"})
        day = self._day(doc["day"])
        since = self._day(doc["since"]) if "since" in doc else None
        if since is not None and since > day:
            fail("since is a day up to the flag's day")
        key = self._key_header(headers)

        def apply(seq):
            self._stale(day)
            row = self._advisory_row(advisory_id)
            if row["withdrawn_day"] is not None:
                raise ApiError(409, "withdrawn", f"advisory {advisory_id} is withdrawn")
            if row["exploited_day"] is not None:
                raise ApiError(409, "already_exploited", "the advisory is flagged")
            when = day if since is None else since
            if when < row["published_day"]:
                raise ApiError(409, "before_publication", "exploited before publication")
            self.store.run("UPDATE advisories SET exploited_day=?, exploited_seq=? "
                           "WHERE advisory_id=?", (when, seq, advisory_id))
            self._accept_day(day, seq)
            return 200, {"advisory": self._advisory_row(advisory_id)}

        return self._idempotent(caller, f"/advisories/{advisory_id}/exploited", doc, key,
                                apply)

    def _advisory_row(self, advisory_id: str) -> dict:
        row = self.store.one(
            "SELECT advisory_id, ecosystem, package, ranges, severity, likelihood, "
            "published_day, exploited_day, amended_day, withdrawn_day FROM advisories "
            "WHERE advisory_id=?", (advisory_id,))
        if row is None:
            raise ApiError(404, "not_found", f"no advisory {advisory_id}")
        row["ranges"] = json.loads(row["ranges"])
        return row

    # ---- deployments and scans (stage-1 §8, stage 4 late scans) -------------------

    def _scans(self, caller, params, query, headers, body):
        deployment_id = params[0]
        self._deployment_row(deployment_id)
        doc = self._object(body)
        self._fields(doc, {"day", "packages"}, {"day", "packages"})
        day = self._day(doc["day"])
        running = self._packages(doc["packages"])
        key = self._key_header(headers)

        def apply(seq):
            highest = self._highest()
            floor = self.store.meta_int("scan_floor")
            if day < highest - LATE_DAYS or day < floor:
                raise ApiError(409, "stale_time", f"day {day} is too far behind {highest}")
            for entry in running.values():
                vkey = versions.key(entry["ecosystem"], entry["version"])
                if self.store.one("SELECT 1 FROM releases WHERE ecosystem=? AND package=? "
                                  "AND vkey=?",
                                  (entry["ecosystem"], entry["package"], vkey)) is None:
                    raise ApiError(409, "unknown_release",
                                   f"{entry['package']} {entry['version']} is not released")
            packages = {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                        for entry in running.values()}
            self.store.run("INSERT INTO scans (deployment_id, day, seq, packages) "
                           "VALUES (?, ?, ?, ?)",
                           (deployment_id, day, seq, json.dumps(list(running.values()))))
            for pair in packages:
                self.store.run("INSERT OR IGNORE INTO deployment_packages_seen "
                               "(deployment_id, key) VALUES (?, ?)", (deployment_id, pair))
            self._running_changed(deployment_id)
            if day < self._highest():
                self._rebuild(deployment_id)
            else:
                self._moment(deployment_id, day, seq, packages)
            self._accept_day(day, seq)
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

        def apply(seq):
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
                (deployment_id, day, seq, new_criticality, json.dumps(new_windows)))
            self._accept_day(day, seq)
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
        row = self.store.read_one("SELECT * FROM deployments WHERE deployment_id=?",
                                  (deployment_id,))
        if row is None:
            raise ApiError(404, "not_found", f"no deployment {deployment_id}")
        day = self._highest() if as_of is None else as_of
        settings = self.store.read_one(
            "SELECT criticality, windows FROM settings WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day))
        scan = self.store.read_one(
            "SELECT day, packages FROM scans WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day))
        if settings is None:
            raise ApiError(404, "not_found", f"no deployment {deployment_id}")
        packages = json.loads(scan["packages"]) if scan is not None else []
        found = {f"{entry['ecosystem']}/{entry['package']}": entry for entry in packages}
        last = self.store.read_one(
            "SELECT MAX(day) AS day FROM scans WHERE deployment_id=?", (deployment_id,))
        last_day = last["day"] if last is not None else None
        if as_of is not None:
            last_day = scan["day"] if scan is not None else None
        return {"deployment_id": deployment_id, "team_id": row["team_id"],
                "criticality": settings["criticality"],
                "windows": json.loads(settings["windows"]),
                "packages": [{"ecosystem": found[key]["ecosystem"],
                              "package": found[key]["package"],
                              "version": found[key]["version"]} for key in sorted(found)],
                "last_scan_day": last_day}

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

    # ---- exposures (stage-1 §9, stage 4 moments) ----------------------------------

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
        known = self._known(query, as_of)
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
        cut = self._cut(known) if known is not None else None
        cache_key = (self._version, day, as_of, known, caller.kind, caller.ref,
                     deployment_id, ecosystem, limit, after)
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
        if known is None:
            if as_of is None:
                where.append("e.closed_day IS NULL")
            else:
                where.append("e.opened_day<=? AND (e.closed_day IS NULL OR e.closed_day>?)")
                args += [as_of, as_of]
            rows = self.store.read(
                "SELECT e.deployment_id, e.advisory_id, e.ecosystem, e.package, "
                "e.opened_day, e.closed_day FROM exposures e "
                + ("WHERE " + " AND ".join(where))
                + " ORDER BY e.deployment_id, e.advisory_id LIMIT ?", (*args, limit + 1))
        else:
            rows = self._episodes_at(known, as_of)
            if deployment_id is not None:
                rows = [row for row in rows if row["deployment_id"] == deployment_id]
            if ecosystem is not None:
                rows = [row for row in rows if row["ecosystem"] == ecosystem]
            if after is not None:
                rows = [row for row in rows
                        if (row["deployment_id"], row["advisory_id"]) > after]
            if caller.kind == "team":
                own = {row["deployment_id"] for row in self.store.read(
                    "SELECT deployment_id FROM deployments WHERE team_id=?", (caller.ref,))}
                rows = [row for row in rows if row["deployment_id"] in own]
            rows.sort(key=lambda row: (row["deployment_id"], row["advisory_id"]))
            rows = rows[:limit + 1]
        page, has_more = rows[:limit], len(rows) > limit
        context = {}
        for row in page:
            deployment = row["deployment_id"]
            if deployment not in context:
                context[deployment] = self._read_context(deployment, day, cut)
        states = self._advisory_states(day, cut)
        accepted = self._acceptance_map(day, cut)
        payload = {"exposures": [self._shown(row, day, cut, context, states, accepted)
                                 for row in page],
                   "has_more": has_more}
        if len(self._page_cache) > 16:
            self._page_cache.clear()
        self._page_cache[cache_key] = payload
        return 200, payload

    def _read_context(self, deployment_id: str, day: int, cut):
        """What the deployment ran at the end of `day`, and the requirements it implies."""
        if cut is None:
            row = self.store.read_one(
                "SELECT packages FROM scans WHERE deployment_id=? AND day<=? "
                "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day))
        else:
            row = self.store.read_one(
                "SELECT packages FROM scans WHERE deployment_id=? AND day<=? AND seq<? "
                "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day, cut))
        packages = {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                    for entry in json.loads(row["packages"])} if row else {}
        return packages, self._tops_of(packages)

    def _shown(self, row: dict, day: int, cut, context: dict, states: dict,
               accepted: dict) -> dict:
        deployment_id = row["deployment_id"]
        packages, tops = context[deployment_id]
        key = f"{row['ecosystem']}/{row['package']}"
        version = packages.get(key, "")
        via = tops.get(key, [])
        advisory = states.get(row["advisory_id"])
        due = fix_by_of(row["opened_day"], advisory["severity"]) if advisory else \
            row["opened_day"]
        until = accepted.get((deployment_id, row["advisory_id"]))
        exploited = advisory is not None and advisory["exploited_day"] is not None \
            and advisory["exploited_day"] <= day
        return {"deployment_id": deployment_id, "advisory_id": row["advisory_id"],
                "ecosystem": row["ecosystem"], "package": row["package"],
                "version": version, "via": via,
                "opened_day": row["opened_day"], "fix_by": due,
                "exploited": exploited,
                "overdue": day > due and until is None,
                "accepted_until": until}

    def _advisory_states(self, day: int, cut) -> dict:
        """Every advisory's severity and exploited day at the end of `day`, batched."""
        if cut is None:
            revisions = self.store.read(
                "SELECT advisory_id, severity FROM advisory_revisions WHERE day<=? "
                "ORDER BY day, seq", (day,))
            flags = self.store.read("SELECT advisory_id, exploited_day FROM advisories")
        else:
            revisions = self.store.read(
                "SELECT advisory_id, severity FROM advisory_revisions WHERE day<=? "
                "AND seq<? ORDER BY day, seq", (day, cut))
            flags = self.store.read(
                "SELECT advisory_id, exploited_day FROM advisories WHERE exploited_seq<?",
                (cut,))
        states = {}
        for row in revisions:
            states[row["advisory_id"]] = {"severity": row["severity"],
                                          "exploited_day": None}
        for row in flags:
            if row["advisory_id"] in states:
                states[row["advisory_id"]]["exploited_day"] = row["exploited_day"]
        return states

    def _acceptance_map(self, day: int, cut) -> dict:
        """The highest `until` covering `day` per (deployment, advisory)."""
        sql = ("SELECT deployment_id, advisory_id, MAX(until_day) AS until FROM acceptances "
               "WHERE from_day<=? AND until_day>=?")
        args = [day, day]
        if cut is not None:
            sql += " AND seq<?"
            args.append(cut)
        sql += " GROUP BY deployment_id, advisory_id"
        return {(row["deployment_id"], row["advisory_id"]): row["until"]
                for row in self.store.read(sql, tuple(args))}

    def _advisory_state(self, advisory_id: str, day: int, cut):
        """An advisory's severity and exploited day at the end of `day`."""
        if cut is None:
            row = self.store.read_one(
                "SELECT r.severity AS severity, a.exploited_day AS exploited_day "
                "FROM advisory_revisions r "
                "JOIN advisories a ON a.advisory_id = r.advisory_id "
                "WHERE r.advisory_id=? AND r.day<=? ORDER BY r.day DESC, r.seq DESC LIMIT 1",
                (advisory_id, day))
            if row is None:
                return None
            exploited = self.store.read_one(
                "SELECT exploited_day, exploited_seq FROM advisories WHERE advisory_id=?",
                (advisory_id,))
            exploited_day = exploited["exploited_day"] if exploited else None
        else:
            row = self.store.read_one(
                "SELECT severity FROM advisory_revisions WHERE advisory_id=? AND day<=? "
                "AND seq<? ORDER BY day DESC, seq DESC LIMIT 1", (advisory_id, day, cut))
            if row is None:
                return None
            exploited = self.store.read_one(
                "SELECT exploited_day FROM advisories WHERE advisory_id=? AND exploited_seq<?",
                (advisory_id, cut))
            exploited_day = exploited["exploited_day"] if exploited else None
        return {"severity": row["severity"], "exploited_day": exploited_day}

    def _accepted_until(self, deployment_id: str, advisory_id: str, day: int, cut):
        sql = ("SELECT MAX(until_day) AS until FROM acceptances WHERE deployment_id=? "
               "AND advisory_id=? AND from_day<=? AND until_day>=?")
        args = [deployment_id, advisory_id, day, day]
        if cut is not None:
            sql += " AND seq<?"
            args.append(cut)
        row = self.store.read_one(sql, tuple(args))
        return row["until"] if row is not None else None

    def _cut(self, known: int):
        """The first acceptance of a request with a day greater than `known`, or None."""
        row = self.store.read_one("SELECT MIN(seq) AS seq FROM request_days WHERE day>?",
                                  (known,))
        return row["seq"] if row is not None and row["seq"] is not None else None

    def _episodes_at(self, known: int, as_of: int) -> list[dict]:
        """Exposures open at the end of `as_of`, as the service knew them at `known`."""
        cut = self._cut(known)
        if cut is None:
            rows = self.store.read(
                "SELECT deployment_id, advisory_id, ecosystem, package, opened_day, closed_day "
                "FROM exposures WHERE opened_day<=? AND (closed_day IS NULL OR closed_day>?)",
                (as_of, as_of))
            return [dict(row) for row in rows]
        return [dict(row) for row in self._derive(cut)
                if row["opened_day"] <= as_of
                and (row["closed_day"] is None or row["closed_day"] > as_of)]

    def _derive(self, cut: int) -> list[dict]:
        """Every exposure derived from the requests accepted before `cut`."""
        cached = self._derived.get(cut)
        if cached is not None:
            return cached
        scans: dict[str, list] = {}
        for row in self.store.all(
                "SELECT deployment_id, day, seq, packages FROM scans WHERE seq<? "
                "ORDER BY day, seq", (cut,)):
            scans.setdefault(row["deployment_id"], []).append(
                (row["day"], row["seq"],
                 {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                  for entry in json.loads(row["packages"])}))
        advisories = {}
        for row in self.store.all(
                "SELECT advisory_id, ecosystem, package, published_day, withdrawn_day, "
                "withdrawn_seq FROM advisories WHERE seq<?", (cut,)):
            advisories[row["advisory_id"]] = row
        revisions: dict[str, list] = {}
        for row in self.store.all(
                "SELECT advisory_id, day, seq, ranges, severity FROM advisory_revisions "
                "WHERE seq<? ORDER BY day, seq", (cut,)):
            revisions.setdefault(row["advisory_id"], []).append(
                (row["day"], row["seq"], json.loads(row["ranges"]), row["severity"]))
        episodes: list[dict] = []
        for deployment_id, found in scans.items():
            episodes.extend(self._derive_one(deployment_id, found, advisories, revisions))
        self._derived[cut] = episodes
        return episodes

    @staticmethod
    def _derive_one(deployment_id, scans, advisories, revisions) -> list[dict]:
        """One deployment's episodes, moment by moment, from its scans and revisions."""
        seen = {key for _, _, packages in scans for key in packages}
        moments = [(day, seq, packages, None) for day, seq, packages in scans]
        for advisory_id, advisory in advisories.items():
            key = f"{advisory['ecosystem']}/{advisory['package']}"
            if key not in seen:
                continue
            for day, seq, ranges, severity in revisions.get(advisory_id, ()):
                moments.append((day, seq, None, advisory_id))
            if advisory["withdrawn_day"] is not None:
                moments.append((advisory["withdrawn_day"], advisory["withdrawn_seq"],
                                None, advisory_id))
        moments.sort(key=lambda moment: moment[:2])
        running: dict = {}
        held: dict[str, dict] = {}
        made: list[dict] = []
        started = False

        def covering(advisory_id, at):
            advisory = advisories[advisory_id]
            if advisory["withdrawn_day"] is not None and                     (advisory["withdrawn_day"], advisory["withdrawn_seq"]) <= at:
                return None
            found = [rev for rev in revisions.get(advisory_id, ()) if rev[:2] <= at]
            return found[-1] if found else None

        for day, seq, packages, advisory_id in moments:
            if packages is not None:
                running = packages
                started = True
                check = {advisory for key in running for advisory in
                         [a for a, row in advisories.items()
                          if f"{row['ecosystem']}/{row['package']}" == key]}
                check |= set(held)
            else:
                if not started:
                    continue
                check = {advisory_id}
            for changed in sorted(check):
                advisory = advisories.get(changed)
                if advisory is None:
                    continue
                key = f"{advisory['ecosystem']}/{advisory['package']}"
                version, rev = running.get(key), covering(changed, (day, seq))
                record = held.get(changed)
                if version is None or rev is None or not versions.inside(
                        advisory["ecosystem"], version, rev[2]):
                    if record is not None:
                        record["closed_day"] = day
                        del held[changed]
                    continue
                if record is None:
                    record = {"deployment_id": deployment_id, "advisory_id": changed,
                              "ecosystem": advisory["ecosystem"],
                              "package": advisory["package"], "opened_day": day,
                              "closed_day": None}
                    held[changed] = record
                    made.append(record)
        return made

    # ---- moments (the live model) -------------------------------------------------

    def _running_changed(self, deployment_id: str) -> None:
        """After a scan: what runs now is the scan with the highest moment."""
        row = self.store.one(
            "SELECT day, packages FROM scans WHERE deployment_id=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id,))
        packages = {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                    for entry in json.loads(row["packages"])} if row else {}
        last = self.store.one("SELECT MAX(day) AS day FROM scans WHERE deployment_id=?",
                              (deployment_id,))
        self.store.run("UPDATE deployments SET packages=?, last_scan_day=? "
                       "WHERE deployment_id=?",
                       (json.dumps(packages), last["day"] if last else None, deployment_id))

    def _moment(self, deployment_id: str, day: int, seq: int, running: dict,
                advisory_id: str | None = None) -> None:
        """Bring a deployment's exposures up to moment (day, seq)."""
        if advisory_id is None:
            check = set()
            for pair in running:
                for row in self.store.all(
                        "SELECT advisory_id FROM advisories WHERE ecosystem=? AND package=?",
                        pair.split("/", 1)):
                    check.add(row["advisory_id"])
            check |= {row["advisory_id"] for row in self.store.all(
                "SELECT advisory_id FROM exposures WHERE deployment_id=? "
                "AND closed_day IS NULL", (deployment_id,))}
        else:
            check = {advisory_id}
        for changed in sorted(check):
            advisory = self.store.one(
                "SELECT advisory_id, ecosystem, package FROM advisories "
                "WHERE advisory_id=?", (changed,))
            if advisory is None:
                continue
            key = f"{advisory['ecosystem']}/{advisory['package']}"
            version = running.get(key)
            covering = self._covering(changed, day, seq)
            held = self.store.one(
                "SELECT 1 FROM exposures WHERE deployment_id=? AND advisory_id=? "
                "AND closed_day IS NULL", (deployment_id, changed))
            if version is None or covering is None or not versions.inside(
                    advisory["ecosystem"], version, covering["ranges"]):
                if held:
                    self.store.run("UPDATE exposures SET closed_day=? WHERE deployment_id=? "
                                   "AND advisory_id=? AND closed_day IS NULL",
                                   (day, deployment_id, changed))
                continue
            if not held:
                self.store.run(
                    "INSERT INTO exposures (deployment_id, advisory_id, ecosystem, package, "
                    "opened_day, closed_day) VALUES (?, ?, ?, ?, ?, NULL)",
                    (deployment_id, changed, advisory["ecosystem"], advisory["package"],
                     day))

    def _covering(self, advisory_id: str, day: int, seq: int):
        advisory = self.store.one(
            "SELECT withdrawn_day, withdrawn_seq FROM advisories WHERE advisory_id=?",
            (advisory_id,))
        if advisory is None:
            return None
        if advisory["withdrawn_day"] is not None and                 (advisory["withdrawn_day"], advisory["withdrawn_seq"]) <= (day, seq):
            return None
        row = self.store.one(
            "SELECT ranges FROM advisory_revisions WHERE advisory_id=? AND day<=? AND seq<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (advisory_id, day, seq))
        if row is None:
            return None
        return {"ranges": json.loads(row["ranges"])}

    def _retell(self, advisory: dict, day: int, seq: int) -> None:
        """Tell again the deployments that run the advisory's package."""
        key = f"{advisory['ecosystem']}/{advisory['package']}"
        for row in self.store.all("SELECT deployment_id, packages FROM deployments"):
            packages = json.loads(row["packages"])
            if key in packages:
                self._moment(row["deployment_id"], day, seq, packages,
                             advisory_id=advisory["advisory_id"])

    def _moment_scan_on_publish(self, ecosystem: str, package: str, day: int,
                                seq: int) -> None:
        """A publication opens exposures on every deployment already running the package."""
        key = f"{ecosystem}/{package}"
        for row in self.store.all("SELECT deployment_id, packages FROM deployments"):
            packages = json.loads(row["packages"])
            if key in packages:
                self._moment(row["deployment_id"], day, seq, packages)

    def _rebuild(self, deployment_id: str) -> None:
        """A late scan: work the deployment's exposures out again from its first scan."""
        self.store.run("DELETE FROM exposures WHERE deployment_id=?", (deployment_id,))
        scans = [(row["day"], row["seq"], {f"{entry['ecosystem']}/{entry['package']}":
                                           entry["version"]
                                           for entry in json.loads(row["packages"])})
                 for row in self.store.all(
                     "SELECT day, seq, packages FROM scans WHERE deployment_id=? "
                     "ORDER BY day, seq", (deployment_id,))]
        seen = {row["key"] for row in self.store.all(
            "SELECT key FROM deployment_packages_seen WHERE deployment_id=?",
            (deployment_id,))}
        advisories = {row["advisory_id"]: row for row in self.store.all(
            "SELECT advisory_id, ecosystem, package, withdrawn_day, withdrawn_seq "
            "FROM advisories")}
        moments = [(day, seq, packages, None) for day, seq, packages in scans]
        for advisory_id, advisory in advisories.items():
            key = f"{advisory['ecosystem']}/{advisory['package']}"
            if key not in seen:
                continue
            for row in self.store.all(
                    "SELECT day, seq FROM advisory_revisions WHERE advisory_id=?",
                    (advisory_id,)):
                moments.append((row["day"], row["seq"], None, advisory_id))
            if advisory["withdrawn_day"] is not None:
                moments.append((advisory["withdrawn_day"], advisory["withdrawn_seq"],
                                None, advisory_id))
        moments.sort(key=lambda moment: moment[:2])
        running, started = {}, False
        for day, seq, packages, advisory_id in moments:
            if packages is not None:
                running, started = packages, True
            elif not started:
                continue
            self._moment(deployment_id, day, seq, running, advisory_id)

    # ---- requirements and top-level packages (stage 3) ----------------------------

    def _requires_of(self, key: str, version: str) -> list[dict]:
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

    # ---- plans (stage-1 §10, stage 2 "Plans", stage 3 "Plans", stage 4) -----------

    def _plans(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"day", "slots"}, {"day", "slots"})
        day = self._day(doc["day"])
        slots = self._int_range(doc["slots"], 0, 1000, "slots")
        key = self._key_header(headers)

        def apply(seq):
            self._stale(day)
            if self.store.one("SELECT 1 FROM plans WHERE day=?", (day,)):
                raise ApiError(409, "already_planned", f"day {day} already has a plan")
            upgrades = self._compute_plan(day, slots)
            self.store.run("INSERT INTO plans (day, slots, upgrades, seq) "
                           "VALUES (?, ?, ?, ?)",
                           (day, slots, json.dumps(upgrades), seq))
            self._accept_day(day, seq)
            return 201, {"plan": {"day": day, "slots": slots, "upgrades": upgrades}}

        return self._idempotent(caller, "/plans", doc, key, apply)

    def _compute_plan(self, day: int, slots: int) -> list[dict]:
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
        accepted = {(row["deployment_id"], row["advisory_id"]) for row in self.store.all(
            "SELECT deployment_id, advisory_id FROM acceptances "
            "WHERE from_day<=? AND until_day>=?", (day, day))}
        advisories = {}
        for row in self.store.all(
                "SELECT advisory_id, ecosystem, package, severity, exploited_day "
                "FROM advisories"):
            severity = self._severity_at(row["advisory_id"], day)
            if severity is None:
                continue
            advisories[row["advisory_id"]] = {**row, "severity": severity}
        ranges = {}
        for row in self.store.all(
                "SELECT advisory_id, ranges FROM advisory_revisions WHERE day<=? "
                "ORDER BY day, seq", (day,)):
            ranges[row["advisory_id"]] = json.loads(row["ranges"])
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

        candidates = []
        for row in self.store.all(
                "SELECT deployment_id, advisory_id, ecosystem, package, opened_day "
                "FROM exposures WHERE closed_day IS NULL"):
            deployment_id = row["deployment_id"]
            key = f"{row['ecosystem']}/{row['package']}"
            if deployment_id in frozen or day % 7 not in windows[deployment_id]:
                continue
            if (deployment_id, row["advisory_id"]) in accepted:
                continue
            current = running[deployment_id].get(key)
            advisory = advisories.get(row["advisory_id"])
            if current is None or advisory is None:
                continue
            at = at_orders[deployment_id][key]
            targets = [(vkey, text) for vkey, text, ordv in releases.get(key, ())
                       if ordv > at and (key, vkey) not in yanked
                       and not versions.inside(key.split("/")[0], text,
                                               ranges.get(row["advisory_id"], ()))]
            if not targets:
                continue
            due = fix_by_of(row["opened_day"], advisory["severity"])
            weight = weight_of(criticality[deployment_id], advisory["severity"],
                               advisory["exploited_day"], day, due)
            candidates.append((-weight, deployment_id, row["advisory_id"], key, targets))
        candidates.sort()

        plan: dict[tuple[str, str], str] = {}
        per_deployment: dict[str, dict[str, str]] = {}
        groups: dict[str, dict[str, str]] = {}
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

        def closing_set(deployment_id: str, key: str, targets, done: dict, memo: dict,
                        epoch: int):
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

    def _severity_at(self, advisory_id: str, day: int):
        row = self.store.read_one(
            "SELECT severity FROM advisory_revisions WHERE advisory_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (advisory_id, day))
        return row["severity"] if row is not None else None

    # ---- summary (stage-1 §11, stage 3 `as_of`, stage 4 `known`) ------------------

    def _summary(self, caller, params, query, headers, body):
        as_of = self._as_of(query)
        known = self._known(query, as_of)
        with self.store.held():
            day = self._highest() if as_of is None else as_of
            cut = self._cut(known) if known is not None else None
            key = (day, as_of, known, self._version)
            if self._summary_cache is not None and self._summary_cache[0] == key:
                return 200, self._summary_cache[1]
            if known is None and as_of is None:
                rows = self.store.all(
                    "SELECT e.deployment_id, e.advisory_id, e.opened_day, "
                    "a.exploited_day FROM exposures e "
                    "JOIN advisories a ON a.advisory_id = e.advisory_id "
                    "WHERE e.closed_day IS NULL")
            else:
                rows = self._episodes_at(known if known is not None else day, day) \
                    if known is not None else [
                        dict(row) for row in self.store.all(
                            "SELECT deployment_id, advisory_id, opened_day FROM exposures "
                            "WHERE opened_day<=? AND (closed_day IS NULL OR closed_day>?)",
                            (day, day))]
            total, overdue, exploited_open = 0, 0, 0
            risk = 0
            criticality: dict = {}
            states = self._advisory_states(day, cut)
            accepted = self._acceptance_map(day, cut)
            for row in rows:
                deployment_id, advisory_id = row["deployment_id"], row["advisory_id"]
                advisory = states.get(advisory_id)
                if advisory is None:
                    continue
                due = fix_by_of(row["opened_day"], advisory["severity"])
                until = accepted.get((deployment_id, advisory_id))
                exploited = advisory["exploited_day"] is not None \
                    and advisory["exploited_day"] <= day
                total += 1
                if exploited:
                    exploited_open += 1
                if day > due and until is None:
                    overdue += 1
                if until is None:
                    if deployment_id not in criticality:
                        criticality[deployment_id] = self._criticality_at(deployment_id,
                                                                         day)
                    risk += weight_of(criticality[deployment_id], advisory["severity"],
                                      advisory["exploited_day"], day, due)
            payload = {"day": day, "open_exposures": total, "overdue": overdue,
                       "exploited_open": exploited_open, "risk": risk}
            self._summary_cache = (key, payload)
            return 200, payload

    def _criticality_at(self, deployment_id: str, day: int) -> int:
        row = self.store.read_one(
            "SELECT criticality FROM settings WHERE deployment_id=? AND day<=? "
            "ORDER BY day DESC, seq DESC LIMIT 1", (deployment_id, day))
        return row["criticality"] if row is not None else 1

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

        def apply(seq):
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
                           (ecosystem, package, vkey, release["version"], day, seq))
            self._accept_day(day, seq)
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

        def apply(seq):
            self._stale(day)
            row = self._deployment_row(deployment_id)
            if caller.kind == "team" and row["team_id"] != caller.ref:
                raise ApiError(404, "not_found", f"no deployment {deployment_id}")
            self.store.run("INSERT INTO freezes (deployment_id, from_day, until_day, day, seq) "
                           "VALUES (?, ?, ?, ?, ?)",
                           (deployment_id, start, until, day, seq))
            self._accept_day(day, seq)
            return 201, {"freeze": {"deployment_id": deployment_id, "from": start,
                                    "until": until, "day": day}}

        return self._idempotent(caller, "/freezes", doc, key, apply)

    def _acceptances(self, caller, params, query, headers, body):
        doc = self._object(body)
        self._fields(doc, {"deployment_id", "advisory_id", "until", "day"},
                     {"deployment_id", "advisory_id", "until", "day"})
        deployment_id = self._ident(doc["deployment_id"], "deployment_id")
        advisory_id = self._ident(doc["advisory_id"], "advisory_id")
        until = self._day(doc["until"])
        day = self._day(doc["day"])
        if until < day:
            fail("until is at least day")
        key = self._key_header(headers)

        def apply(seq):
            self._stale(day)
            row = self._deployment_row(deployment_id)
            if caller.kind == "team" and row["team_id"] != caller.ref:
                raise ApiError(404, "not_found", f"no deployment {deployment_id}")
            if not self.store.one(
                    "SELECT 1 FROM exposures WHERE deployment_id=? AND advisory_id=? "
                    "AND closed_day IS NULL", (deployment_id, advisory_id)):
                raise ApiError(409, "not_exposed", "no open exposure to accept")
            self.store.run("INSERT INTO acceptances (deployment_id, advisory_id, from_day, "
                           "until_day, day, seq) VALUES (?, ?, ?, ?, ?, ?)",
                           (deployment_id, advisory_id, day, until, day, seq))
            self._accept_day(day, seq)
            return 201, {"acceptance": {"deployment_id": deployment_id,
                                        "advisory_id": advisory_id, "from": day,
                                        "until": until}}

        return self._idempotent(caller, "/acceptances", doc, key, apply)

    # ---- days, retries and reads of the past -------------------------------------

    def _highest(self) -> int:
        return self.store.meta_int("highest_day")

    def _highest_read(self) -> int:
        row = self.store.read_one("SELECT value FROM meta WHERE key='highest_day'")
        return int(row["value"]) if row else 0

    def _as_of(self, query: dict):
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

    def _known(self, query: dict, as_of):
        if "known" not in query:
            return None
        if as_of is None:
            fail("known needs as_of")
        raw = query["known"][0]
        if not re.fullmatch(r"[0-9]+", raw or ""):
            fail("known must be a day")
        value = int(raw)
        highest = self._highest_read()
        floor_row = self.store.read_one("SELECT value FROM meta WHERE key='known_floor'")
        floor = int(floor_row["value"]) if floor_row is not None else 0
        if value < as_of or value > highest or value < floor:
            fail("known is a day from as_of to the highest accepted day")
        return value

    def _stale(self, day: int) -> None:
        if day < self._highest():
            raise ApiError(409, "stale_time", f"day {day} is behind {self._highest()}")

    def _accept_day(self, day: int, seq: int) -> None:
        self.store.run("INSERT INTO request_days (seq, day) VALUES (?, ?)", (seq, day))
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
            seq = self.store.next_seq()
            try:
                status, payload = apply(seq)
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
