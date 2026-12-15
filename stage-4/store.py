"""Durable state for the Exposure service (stage 3).

One SQLite database in WAL mode. Every accepted request commits before its response
leaves the process, so a container killed without warning still answers from the same
state afterwards (stage-1 §2, §12, §13).

Stage 3 keeps history rather than only the present: exposures are episodes with a
`closed_day`, so the fleet can be read as it stood at the end of an earlier day. A
release carries the requirements of its version. `import_document` accepts this
stage's export, a stage-2 export (nothing required, ecosystems kept) and a stage-1
export (every package `plain`).
"""
from __future__ import annotations

import contextlib
import json
import os
import re
import sqlite3
import threading

import versions

PACKAGE = re.compile(r"[a-z0-9][a-z0-9-]{0,63}\Z")

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS teams (
    team_id TEXT PRIMARY KEY,
    token   TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS tokens (
    token TEXT PRIMARY KEY,
    kind  TEXT NOT NULL,
    ref   TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS tokens_seen (
    token TEXT PRIMARY KEY);

CREATE TABLE IF NOT EXISTS deployments (
    deployment_id TEXT PRIMARY KEY,
    team_id       TEXT NOT NULL,
    criticality   INTEGER NOT NULL,
    windows       TEXT NOT NULL,
    packages      TEXT NOT NULL,
    last_scan_day INTEGER);

CREATE TABLE IF NOT EXISTS settings (
    deployment_id TEXT NOT NULL,
    day           INTEGER NOT NULL,
    seq           INTEGER NOT NULL,
    criticality   INTEGER NOT NULL,
    windows       TEXT NOT NULL,
    PRIMARY KEY (deployment_id, day, seq));

CREATE TABLE IF NOT EXISTS scans (
    deployment_id TEXT NOT NULL,
    day           INTEGER NOT NULL,
    seq           INTEGER NOT NULL,
    packages      TEXT NOT NULL);

CREATE INDEX IF NOT EXISTS scans_by_deployment ON scans (deployment_id, day, seq);

CREATE TABLE IF NOT EXISTS releases (
    ecosystem TEXT NOT NULL,
    package   TEXT NOT NULL,
    version   TEXT NOT NULL,
    vkey      TEXT NOT NULL,
    requires  TEXT NOT NULL,
    day       INTEGER NOT NULL,
    seq       INTEGER NOT NULL,
    PRIMARY KEY (ecosystem, package, vkey));

CREATE TABLE IF NOT EXISTS advisories (
    advisory_id   TEXT PRIMARY KEY,
    ecosystem     TEXT NOT NULL,
    package       TEXT NOT NULL,
    ranges        TEXT NOT NULL,
    severity      INTEGER NOT NULL,
    likelihood    INTEGER NOT NULL,
    published_day INTEGER NOT NULL,
    exploited_day INTEGER,
    exploited_seq INTEGER,
    amended_day   INTEGER,
    withdrawn_day INTEGER,
    withdrawn_seq INTEGER,
    seq           INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS advisory_revisions (
    advisory_id TEXT NOT NULL,
    day         INTEGER NOT NULL,
    seq         INTEGER NOT NULL,
    ranges      TEXT NOT NULL,
    severity    INTEGER NOT NULL,
    PRIMARY KEY (advisory_id, day, seq));

CREATE INDEX IF NOT EXISTS advisories_by_package ON advisories (ecosystem, package);

CREATE TABLE IF NOT EXISTS exposures (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    deployment_id TEXT NOT NULL,
    advisory_id   TEXT NOT NULL,
    ecosystem     TEXT NOT NULL,
    package       TEXT NOT NULL,
    opened_day    INTEGER NOT NULL,
    closed_day    INTEGER);

CREATE TABLE IF NOT EXISTS deployment_packages_seen (
    deployment_id TEXT NOT NULL,
    key           TEXT NOT NULL,
    PRIMARY KEY (deployment_id, key));

CREATE TABLE IF NOT EXISTS acceptances (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    deployment_id TEXT NOT NULL,
    advisory_id   TEXT NOT NULL,
    from_day      INTEGER NOT NULL,
    until_day     INTEGER NOT NULL,
    day           INTEGER NOT NULL,
    seq           INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS request_days (
    seq INTEGER PRIMARY KEY,
    day INTEGER NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS exposures_open
    ON exposures (deployment_id, advisory_id) WHERE closed_day IS NULL;

CREATE TABLE IF NOT EXISTS plans (
    day      INTEGER PRIMARY KEY,
    slots    INTEGER NOT NULL,
    upgrades TEXT NOT NULL,
    seq      INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS yanks (
    ecosystem TEXT NOT NULL,
    package   TEXT NOT NULL,
    vkey      TEXT NOT NULL,
    version   TEXT NOT NULL,
    day       INTEGER NOT NULL,
    seq       INTEGER NOT NULL,
    PRIMARY KEY (ecosystem, package, vkey));

CREATE TABLE IF NOT EXISTS freezes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    deployment_id TEXT NOT NULL,
    from_day      INTEGER NOT NULL,
    until_day     INTEGER NOT NULL,
    day           INTEGER NOT NULL,
    seq           INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS idempotency (
    kind     TEXT NOT NULL,
    ref      TEXT NOT NULL,
    key      TEXT NOT NULL,
    path     TEXT NOT NULL,
    body     TEXT NOT NULL,
    status   INTEGER NOT NULL,
    response TEXT NOT NULL,
    PRIMARY KEY (kind, ref, key));
"""

TABLES = ("idempotency", "freezes", "yanks", "plans", "acceptances", "request_days",
          "exposures", "deployment_packages_seen", "advisory_revisions", "advisories",
          "releases", "scans", "settings", "deployments", "tokens_seen", "tokens",
          "teams", "meta")

FORMAT = "exposure-state"
VERSION = 4
STAGE3_VERSION = 3
STAGE2_VERSION = 2
STAGE1_VERSION = 1


def _int_or_none(value) -> bool:
    return value is None or type(value) is int


def _matches(value, kind) -> bool:
    """Whether `value` has the type `kind` names: exact for int and str."""
    if kind is str:
        return type(value) is str
    if kind is int:
        return type(value) is int
    if kind is list:
        return isinstance(value, list)
    if kind is dict:
        return isinstance(value, dict)
    return bool(kind(value))


ROW_SPECS = {
    "teams": {"team_id": str, "token": str},
    "tokens": {"token": str, "kind": str, "ref": str},
    "deployments": {"deployment_id": str, "team_id": str, "criticality": int,
                    "windows": list, "packages": list, "last_scan_day": _int_or_none},
    "settings": {"deployment_id": str, "day": int, "seq": int,
                 "criticality": int, "windows": list},
    "scans": {"deployment_id": str, "day": int, "seq": int, "packages": list},
    "releases": {"ecosystem": str, "package": str, "version": str, "requires": list,
                 "day": int, "seq": int},
    "advisories": {"advisory_id": str, "ecosystem": str, "package": str, "ranges": list,
                   "severity": int, "likelihood": int, "published_day": int,
                   "exploited_day": _int_or_none, "exploited_seq": _int_or_none,
                   "amended_day": _int_or_none, "withdrawn_day": _int_or_none,
                   "withdrawn_seq": _int_or_none, "seq": int},
    "advisory_revisions": {"advisory_id": str, "day": int, "seq": int, "ranges": list,
                           "severity": int},
    "exposures": {"deployment_id": str, "advisory_id": str, "ecosystem": str,
                  "package": str, "opened_day": int, "closed_day": _int_or_none},
    "acceptances": {"deployment_id": str, "advisory_id": str, "from": int, "until": int,
                    "day": int, "seq": int},
    "request_days": {"seq": int, "day": int},
    "plans": {"day": int, "slots": int, "upgrades": list, "seq": int},
    "yanks": {"ecosystem": str, "package": str, "version": str, "day": int, "seq": int},
    "freezes": {"deployment_id": str, "from": int, "until": int, "day": int, "seq": int},
    "idempotency": {"kind": str, "ref": str, "key": str, "path": str, "body": str,
                    "status": int, "response": str},
}

ROW_SPECS_ORDER = tuple(ROW_SPECS.items())

# A stage-3 export: advisories never amended or withdrawn, exposures with a version and a
# fix-by day, no acceptances and no request-day log.
STAGE3_SPECS = {
    "teams": {"team_id": str, "token": str},
    "tokens": {"token": str, "kind": str, "ref": str},
    "deployments": {"deployment_id": str, "team_id": str, "criticality": int,
                    "windows": list, "packages": list, "last_scan_day": _int_or_none},
    "settings": {"deployment_id": str, "day": int, "seq": int,
                 "criticality": int, "windows": list},
    "scans": {"deployment_id": str, "day": int, "seq": int, "packages": list},
    "releases": {"ecosystem": str, "package": str, "version": str, "requires": list,
                 "day": int, "seq": int},
    "advisories": {"advisory_id": str, "ecosystem": str, "package": str, "ranges": list,
                   "severity": int, "likelihood": int, "published_day": int,
                   "exploited_day": _int_or_none, "seq": int},
    "exposures": {"deployment_id": str, "advisory_id": str, "ecosystem": str,
                  "package": str, "version": str, "opened_day": int, "fix_by": int,
                  "closed_day": _int_or_none},
    "plans": {"day": int, "slots": int, "upgrades": list, "seq": int},
    "yanks": {"ecosystem": str, "package": str, "version": str, "day": int, "seq": int},
    "freezes": {"deployment_id": str, "from": int, "until": int, "day": int, "seq": int},
    "idempotency": {"kind": str, "ref": str, "key": str, "path": str, "body": str,
                    "status": int, "response": str},
}

# A stage-2 export: no requirements, no exposure history, no yanks' amendments either.
STAGE2_SPECS = {key: {name: kind for name, kind in spec.items() if name != "requires"}
                for key, spec in STAGE3_SPECS.items()}
STAGE2_SPECS["exposures"] = {name: kind for name, kind in STAGE3_SPECS["exposures"].items()
                             if name != "closed_day"}
STAGE2_SPECS.pop("freezes")
STAGE2_SPECS["freezes"] = STAGE3_SPECS["freezes"]

# A stage-1 export: no ecosystems, no yanks, no freezes, packages as {package: version}.
STAGE1_SPECS = {
    "teams": {"team_id": str, "token": str},
    "tokens": {"token": str, "kind": str, "ref": str},
    "deployments": {"deployment_id": str, "team_id": str, "criticality": int,
                    "windows": list, "packages": dict, "last_scan_day": _int_or_none},
    "settings": {"deployment_id": str, "day": int, "seq": int,
                 "criticality": int, "windows": list},
    "scans": {"deployment_id": str, "day": int, "seq": int, "packages": dict},
    "releases": {"package": str, "version": str, "day": int, "seq": int},
    "advisories": {"advisory_id": str, "package": str, "ranges": list, "severity": int,
                   "likelihood": int, "published_day": int,
                   "exploited_day": _int_or_none, "seq": int},
    "exposures": {"deployment_id": str, "advisory_id": str, "package": str,
                  "version": str, "opened_day": int, "fix_by": int},
    "plans": {"day": int, "slots": int, "upgrades": list, "seq": int},
    "idempotency": {"kind": str, "ref": str, "key": str, "path": str, "body": str,
                    "status": int, "response": str},
}

JSON_COLUMNS = {
    "deployments": ("windows", "packages"),
    "settings": ("windows",),
    "scans": ("packages",),
    "releases": ("requires",),
    "advisories": ("ranges",),
    "advisory_revisions": ("ranges",),
    "plans": ("upgrades",),
}
# `from` and `until` are SQL keywords; the export names them as the document does.
SELECT_COLUMNS = {
    "freezes": 'deployment_id, from_day AS "from", until_day AS "until", day, seq',
    "acceptances": 'deployment_id, advisory_id, from_day AS "from", '
                   'until_day AS "until", day, seq',
}


class Store:
    """All service state, behind one lock and one durable SQLite database."""

    def __init__(self, path: str):
        folder = os.path.dirname(os.path.abspath(path))
        os.makedirs(folder, exist_ok=True)
        self._path = path
        self._lock = threading.RLock()
        self._local = threading.local()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=NORMAL")
        self._db.execute("PRAGMA busy_timeout=10000")
        self._db.executescript(SCHEMA)
        self._db.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('highest_day', '0')")
        self._db.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('seq', '0')")
        self._db.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('as_of_floor', '0')")
        self._db.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('scan_floor', '0')")
        self._db.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('known_floor', '0')")

    # ---- reads and writes ---------------------------------------------------------

    def read(self, sql: str, args: tuple = ()) -> list[dict]:
        """Read-only query on a per-thread connection (WAL readers never block)."""
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self._path, check_same_thread=True, isolation_level=None)
            conn.row_factory = sqlite3.Row
            self._local.conn = conn
        return [dict(row) for row in conn.execute(sql, args).fetchall()]

    def read_one(self, sql: str, args: tuple = ()) -> dict | None:
        rows = self.read(sql, args)
        return rows[0] if rows else None

    def all(self, sql: str, args: tuple = ()) -> list[dict]:
        with self._lock:
            return [dict(row) for row in self._db.execute(sql, args).fetchall()]

    def one(self, sql: str, args: tuple = ()) -> dict | None:
        with self._lock:
            row = self._db.execute(sql, args).fetchone()
            return dict(row) if row is not None else None

    def run(self, sql: str, args: tuple = ()) -> None:
        with self._lock:
            self._db.execute(sql, args)

    @contextlib.contextmanager
    def held(self):
        """Hold the state lock: a reader that needs a consistent multi-query view."""
        with self._lock:
            yield

    @contextlib.contextmanager
    def tx(self):
        """One write transaction: committed on success, rolled back on any exception."""
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def next_seq(self) -> int:
        with self._lock:
            row = self._db.execute("SELECT value FROM meta WHERE key='seq'").fetchone()
            value = int(row["value"]) + 1
            self._db.execute("UPDATE meta SET value=? WHERE key='seq'", (str(value),))
            return value

    def meta_int(self, key: str, default: int = 0) -> int:
        row = self.one("SELECT value FROM meta WHERE key=?", (key,))
        return int(row["value"]) if row is not None else default

    def meta_set(self, key: str, value: int) -> None:
        self.run("INSERT INTO meta (key, value) VALUES (?, ?) "
                 "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, str(value)))

    def clear(self) -> None:
        for table in TABLES:
            self._db.execute(f"DELETE FROM {table}")
        self._db.execute("DELETE FROM sqlite_sequence")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('highest_day', '0')")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('seq', '0')")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('as_of_floor', '0')")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('scan_floor', '0')")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('known_floor', '0')")

    # ---- state transfer (stage-1 §13) ---------------------------------------------

    def export(self) -> dict:
        doc: dict = {"format": FORMAT, "version": VERSION}
        for table, spec in ROW_SPECS_ORDER:
            columns = SELECT_COLUMNS.get(table, ", ".join(spec))
            rows = self.all(f"SELECT {columns} FROM {table}")
            for row in rows:
                for column in JSON_COLUMNS.get(table, ()):
                    row[column] = json.loads(row[column])
                if table == "deployments":
                    row["packages"] = [{"ecosystem": key.split("/")[0],
                                        "package": key.split("/")[1], "version": version}
                                       for key, version in sorted(row["packages"].items())]
            doc[table] = rows
        doc["tokens_seen"] = [row["token"] for row in
                              self.all("SELECT token FROM tokens_seen ORDER BY token")]
        doc["meta"] = {"highest_day": self.meta_int("highest_day"),
                       "seq": self.meta_int("seq"),
                       "as_of_floor": self.meta_int("as_of_floor"),
                       "scan_floor": self.meta_int("scan_floor"),
                       "known_floor": self.meta_int("known_floor")}
        return doc

    def import_document(self, doc) -> None:
        """Replace all state with `doc`; ValueError for anything else, changing nothing."""
        rows = self._validated(doc)
        try:
            with self.tx():
                self.clear()
                self._insert(rows)
                for key in ("highest_day", "seq", "as_of_floor", "scan_floor",
                            "known_floor"):
                    self.meta_set(key, rows["meta"][key])
        except sqlite3.IntegrityError as exc:
            raise ValueError(f"the document is inconsistent: {exc}") from None

    def _insert(self, rows: dict) -> None:
        for team in rows["teams"]:
            self.run("INSERT INTO teams (team_id, token) VALUES (?, ?)",
                     (team["team_id"], team["token"]))
        for token in rows["tokens"]:
            self.run("INSERT INTO tokens (token, kind, ref) VALUES (?, ?, ?)",
                     (token["token"], token["kind"], token["ref"]))
        for token in rows["tokens_seen"]:
            self.run("INSERT INTO tokens_seen (token) VALUES (?)", (token,))
        for row in rows["deployments"]:
            packages = {f"{entry['ecosystem']}/{entry['package']}": entry["version"]
                        for entry in row["packages"]}
            self.run("INSERT INTO deployments (deployment_id, team_id, criticality, windows, "
                     "packages, last_scan_day) VALUES (?, ?, ?, ?, ?, ?)",
                     (row["deployment_id"], row["team_id"], row["criticality"],
                      json.dumps(row["windows"]), json.dumps(packages),
                      row["last_scan_day"]))
        for row in rows["settings"]:
            self.run("INSERT INTO settings (deployment_id, day, seq, criticality, windows) "
                     "VALUES (?, ?, ?, ?, ?)",
                     (row["deployment_id"], row["day"], row["seq"], row["criticality"],
                      json.dumps(row["windows"])))
        for row in rows["scans"]:
            self.run("INSERT INTO scans (deployment_id, day, seq, packages) "
                     "VALUES (?, ?, ?, ?)",
                     (row["deployment_id"], row["day"], row["seq"],
                      json.dumps(row["packages"])))
            for entry in row["packages"]:
                self.run("INSERT OR IGNORE INTO deployment_packages_seen "
                         "(deployment_id, key) VALUES (?, ?)",
                         (row["deployment_id"], f"{entry['ecosystem']}/{entry['package']}"))
        for row in rows["releases"]:
            self.run("INSERT INTO releases (ecosystem, package, version, vkey, requires, "
                     "day, seq) VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (row["ecosystem"], row["package"], row["version"],
                      versions.key(row["ecosystem"], row["version"]),
                      json.dumps(row["requires"]), row["day"], row["seq"]))
        for row in rows["advisories"]:
            self.run("INSERT INTO advisories (advisory_id, ecosystem, package, ranges, "
                     "severity, likelihood, published_day, exploited_day, exploited_seq, "
                     "amended_day, withdrawn_day, withdrawn_seq, seq) "
                     "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                     (row["advisory_id"], row["ecosystem"], row["package"],
                      json.dumps(row["ranges"]), row["severity"], row["likelihood"],
                      row["published_day"], row["exploited_day"], row["exploited_seq"],
                      row["amended_day"], row["withdrawn_day"], row["withdrawn_seq"],
                      row["seq"]))
        for row in rows["advisory_revisions"]:
            self.run("INSERT INTO advisory_revisions (advisory_id, day, seq, ranges, severity) "
                     "VALUES (?, ?, ?, ?, ?)",
                     (row["advisory_id"], row["day"], row["seq"],
                      json.dumps(row["ranges"]), row["severity"]))
        for row in rows["exposures"]:
            self.run("INSERT INTO exposures (deployment_id, advisory_id, ecosystem, package, "
                     "opened_day, closed_day) VALUES (?, ?, ?, ?, ?, ?)",
                     (row["deployment_id"], row["advisory_id"], row["ecosystem"],
                      row["package"], row["opened_day"], row["closed_day"]))
        for row in rows["acceptances"]:
            self.run("INSERT INTO acceptances (deployment_id, advisory_id, from_day, "
                     "until_day, day, seq) VALUES (?, ?, ?, ?, ?, ?)",
                     (row["deployment_id"], row["advisory_id"], row["from"], row["until"],
                      row["day"], row["seq"]))
        for row in rows["request_days"]:
            self.run("INSERT INTO request_days (seq, day) VALUES (?, ?)",
                     (row["seq"], row["day"]))
        for row in rows["plans"]:
            self.run("INSERT INTO plans (day, slots, upgrades, seq) VALUES (?, ?, ?, ?)",
                     (row["day"], row["slots"], json.dumps(row["upgrades"]), row["seq"]))
        for row in rows["yanks"]:
            self.run("INSERT INTO yanks (ecosystem, package, vkey, version, day, seq) "
                     "VALUES (?, ?, ?, ?, ?, ?)",
                     (row["ecosystem"], row["package"],
                      versions.key(row["ecosystem"], row["version"]), row["version"],
                      row["day"], row["seq"]))
        for row in rows["freezes"]:
            self.run("INSERT INTO freezes (deployment_id, from_day, until_day, day, seq) "
                     "VALUES (?, ?, ?, ?, ?)",
                     (row["deployment_id"], row["from"], row["until"], row["day"],
                      row["seq"]))
        for row in rows["idempotency"]:
            self.run("INSERT INTO idempotency (kind, ref, key, path, body, status, response) "
                     "VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (row["kind"], row["ref"], row["key"], row["path"], row["body"],
                      row["status"], row["response"]))

    # ---- validation ---------------------------------------------------------------

    @staticmethod
    def _validated(doc) -> dict:
        if not isinstance(doc, dict):
            raise ValueError("an export document is a JSON object")
        if doc.get("format") != FORMAT or doc.get("version") not in (
                VERSION, STAGE3_VERSION, STAGE2_VERSION, STAGE1_VERSION):
            raise ValueError("this is not an export document from this service")
        version = doc["version"]
        specs = {VERSION: ROW_SPECS, STAGE3_VERSION: STAGE3_SPECS,
                 STAGE2_VERSION: STAGE2_SPECS, STAGE1_VERSION: STAGE1_SPECS}[version]
        if version == VERSION:
            meta_fields = {"highest_day", "seq", "as_of_floor", "scan_floor", "known_floor"}
        elif version == STAGE3_VERSION:
            meta_fields = {"highest_day", "seq", "as_of_floor"}
        else:
            meta_fields = {"highest_day", "seq"}
        expected = set(specs) | {"tokens_seen", "meta", "format", "version"}
        if set(doc) != expected:
            raise ValueError("the document's fields are not an export's")
        rows = {}
        for table, spec in specs.items():
            listed = doc[table]
            if not isinstance(listed, list):
                raise ValueError(f"{table} is not a list")
            checked = []
            for row in listed:
                if not isinstance(row, dict) or set(row) != set(spec):
                    raise ValueError(f"a {table} row is not one of this service's")
                for column, kind in spec.items():
                    if not _matches(row[column], kind):
                        raise ValueError(f"a {table} row has an invalid {column}")
                checked.append(row)
            rows[table] = checked
        seen = doc["tokens_seen"]
        if not isinstance(seen, list) or not all(isinstance(token, str) for token in seen):
            raise ValueError("tokens_seen is not a list of strings")
        rows["tokens_seen"] = seen
        meta = doc["meta"]
        if not isinstance(meta, dict) or set(meta) != meta_fields \
                or type(meta["highest_day"]) is not int or meta["highest_day"] < 0 \
                or type(meta["seq"]) is not int or meta["seq"] < 0:
            raise ValueError("meta is not an export's")
        rows["meta"] = meta
        if version == STAGE1_VERSION:
            rows = Store._from_stage1(rows)
        elif version == STAGE2_VERSION:
            rows = Store._from_stage2(rows)
        elif version == STAGE3_VERSION:
            rows = Store._from_stage3(rows)
        Store._consistent(rows)
        return rows

    @staticmethod
    def _from_stage3(rows: dict) -> dict:
        """A stage-3 export: advisories never amended, no acceptances, no request log."""
        floor = rows["meta"]["highest_day"]
        rows["meta"] = {"highest_day": floor, "seq": rows["meta"]["seq"],
                        "as_of_floor": rows["meta"].get("as_of_floor", floor),
                        "scan_floor": floor, "known_floor": floor}
        for row in rows["advisories"]:
            row["amended_day"] = None
            row["withdrawn_day"] = None
            row["withdrawn_seq"] = None
            row["exploited_seq"] = None
        rows["advisory_revisions"] = [
            {"advisory_id": row["advisory_id"], "day": row["published_day"], "seq": 0,
             "ranges": row["ranges"], "severity": row["severity"]}
            for row in rows["advisories"]]
        episodes = []
        for row in rows["exposures"]:
            episodes.append({"deployment_id": row["deployment_id"],
                             "advisory_id": row["advisory_id"],
                             "ecosystem": row["ecosystem"], "package": row["package"],
                             "opened_day": row["opened_day"],
                             "closed_day": row.get("closed_day")})
        rows["exposures"] = episodes
        rows["acceptances"] = []
        rows["request_days"] = []
        return rows

    @staticmethod
    def _from_stage2(rows: dict) -> dict:
        """A stage-2 export: nothing is required, nothing is closed."""
        for row in rows["releases"]:
            row["requires"] = []
        for row in rows["exposures"]:
            row["closed_day"] = None
        return Store._from_stage3(rows)

    @staticmethod
    def _from_stage1(rows: dict) -> dict:
        """A stage-1 export, with every package in `plain`."""
        for row in rows["deployments"]:
            row["packages"] = [{"ecosystem": "plain", "package": package, "version": version}
                               for package, version in row["packages"].items()]
        for row in rows["scans"]:
            row["packages"] = [{"ecosystem": "plain", "package": package, "version": version}
                               for package, version in row["packages"].items()]
        for table in ("releases", "advisories", "exposures"):
            for row in rows[table]:
                row["ecosystem"] = "plain"
        for row in rows["plans"]:
            row["upgrades"] = [{**upgrade, "ecosystem": "plain"}
                               for upgrade in row["upgrades"]]
        rows["yanks"] = []
        rows["freezes"] = []
        return Store._from_stage2(rows)


    @staticmethod
    def _consistent(rows: dict) -> None:
        """Refuse a shape-valid document whose rows contradict each other."""

        def unique(values, what: str) -> None:
            seen = set()
            for value in values:
                if value in seen:
                    raise ValueError(f"{what} repeats")
                seen.add(value)

        def check_version(ecosystem, text_value, what: str) -> str:
            try:
                return versions.key(ecosystem, text_value)
            except ValueError:
                raise ValueError(f"a {what} is not a version of {ecosystem}") from None

        def check_ranges(ecosystem, ranges, what: str) -> None:
            if not isinstance(ranges, list) or not 1 <= len(ranges) <= 10:
                raise ValueError(f"{what} holds 1 to 10 ranges")
            for bound in ranges:
                if not isinstance(bound, dict) or set(bound) != {"introduced", "fixed"}:
                    raise ValueError(f"a {what} range is not one of this service's")
                for side in ("introduced", "fixed"):
                    if bound[side] is not None:
                        check_version(ecosystem, bound[side], "range bound")
                if bound["introduced"] is not None and bound["fixed"] is not None \
                        and versions.order(ecosystem, bound["introduced"]) \
                        >= versions.order(ecosystem, bound["fixed"]):
                    raise ValueError(f"a {what} range is empty")

        teams = rows["teams"]
        unique((team["team_id"] for team in teams), "a team id")
        unique((team["token"] for team in teams), "a team token")
        team_ids = {team["team_id"] for team in teams}

        tokens = rows["tokens"]
        unique((token["token"] for token in tokens), "a token")
        unique(((token["kind"], token["ref"]) for token in tokens), "a caller")
        for token in tokens:
            if token["kind"] not in ("feed", "scanner", "ops", "team"):
                raise ValueError("a token names an unknown caller kind")
            if token["kind"] == "team":
                if token["ref"] not in team_ids:
                    raise ValueError("a token names an unknown team")
            elif token["ref"] != "":
                raise ValueError("a role token carries a team id")
        for kind in ("feed", "scanner", "ops"):
            if sum(1 for token in tokens if token["kind"] == kind) != 1:
                raise ValueError(f"the document has no single {kind} token")
        for team in teams:
            if not any(token["kind"] == "team" and token["ref"] == team["team_id"]
                       and token["token"] == team["token"] for token in tokens):
                raise ValueError("a team's token is not in the token table")

        seen_tokens = rows["tokens_seen"]
        unique(seen_tokens, "a held token")
        if not {token["token"] for token in tokens} <= set(seen_tokens):
            raise ValueError("a held token is missing from tokens_seen")

        deployments = rows["deployments"]
        unique((row["deployment_id"] for row in deployments), "a deployment id")
        deployment_ids = {row["deployment_id"] for row in deployments}
        for row in deployments:
            if row["team_id"] not in team_ids:
                raise ValueError("a deployment names an unknown team")
            if not isinstance(row["criticality"], int) or not 1 <= row["criticality"] <= 5:
                raise ValueError("a deployment has an invalid criticality")
            windows = row["windows"]
            if not windows or not all(type(day) is int and 0 <= day <= 6 for day in windows) \
                    or len(set(windows)) != len(windows):
                raise ValueError("a deployment has invalid windows")
            unique((f"{entry['ecosystem']}/{entry['package']}" for entry in row["packages"]),
                   "a deployment package")
            for entry in row["packages"]:
                Store._check_entry(entry, check_version, "deployment package")

        unique(((row["deployment_id"], row["day"], row["seq"]) for row in rows["settings"]),
               "a setting")
        for row in rows["settings"]:
            if row["deployment_id"] not in deployment_ids or row["day"] < 0 or row["seq"] < 0:
                raise ValueError("a setting names an unknown deployment or a bad day")
        for row in rows["scans"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("a scan names an unknown deployment")
            for entry in row["packages"]:
                Store._check_entry(entry, check_version, "scan package")

        release_keys = set()
        for row in rows["releases"]:
            vkey = check_version(row["ecosystem"], row["version"], "release")
            key = (row["ecosystem"], row["package"], vkey)
            if key in release_keys:
                raise ValueError("a release repeats")
            release_keys.add(key)
            names = set()
            if len(row["requires"]) > 10:
                raise ValueError("a release requires more than ten packages")
            for requirement in row["requires"]:
                if not isinstance(requirement, dict) or \
                        set(requirement) != {"package", "range"}:
                    raise ValueError("a requirement is not one of this service's")
                package = requirement["package"]
                if not isinstance(package, str) or not PACKAGE.fullmatch(package) \
                        or package == row["package"]:
                    raise ValueError("a requirement names an invalid or its own package")
                if package in names:
                    raise ValueError("a release requires a package twice")
                names.add(package)
                check_ranges(row["ecosystem"], [requirement["range"]], "requirement")

        unique(((row["ecosystem"], row["package"], check_version(
            row["ecosystem"], row["version"], "yank")) for row in rows["yanks"]), "a yank")
        for row in rows["yanks"]:
            key = (row["ecosystem"], row["package"],
                   check_version(row["ecosystem"], row["version"], "yank"))
            if key not in release_keys:
                raise ValueError("a yank names a version that is not released")

        advisories = rows["advisories"]
        unique((row["advisory_id"] for row in advisories), "an advisory id")
        advisory_by_id = {row["advisory_id"]: row for row in advisories}
        for row in advisories:
            check_ranges(row["ecosystem"], row["ranges"], "advisory")
            if not 0 <= row["severity"] <= 100 or not 0 <= row["likelihood"] <= 1000:
                raise ValueError("an advisory has an invalid severity or likelihood")
            if (row["withdrawn_day"] is None) != (row["withdrawn_seq"] is None):
                raise ValueError("an advisory is half withdrawn")
            if row["withdrawn_day"] is not None and row["withdrawn_day"] < row["published_day"]:
                raise ValueError("an advisory is withdrawn before it is published")

        revisions = rows["advisory_revisions"]
        unique(((row["advisory_id"], row["day"], row["seq"]) for row in revisions),
               "an advisory revision")
        by_advisory: dict[str, list] = {}
        for row in revisions:
            if row["advisory_id"] not in advisory_by_id:
                raise ValueError("a revision names an unknown advisory")
            advisory = advisory_by_id[row["advisory_id"]]
            check_ranges(advisory["ecosystem"], row["ranges"], "advisory")
            if not 0 <= row["severity"] <= 100:
                raise ValueError("a revision has an invalid severity")
            by_advisory.setdefault(row["advisory_id"], []).append(row)
        for advisory_id, found in by_advisory.items():
            found.sort(key=lambda entry: (entry["day"], entry["seq"]))
            advisory = advisory_by_id[advisory_id]
            if found[0]["day"] != advisory["published_day"]:
                raise ValueError("an advisory's first revision is not its publication")
            last = found[-1]
            if last["ranges"] != advisory["ranges"] or last["severity"] != advisory["severity"]:
                raise ValueError("an advisory's current values are not its last revision")
            if advisory["amended_day"] is not None and \
                    advisory["amended_day"] != last["day"] and last["day"] != advisory["published_day"]:
                raise ValueError("an advisory's amended day is not its last revision")
        for advisory_id in advisory_by_id:
            if advisory_id not in by_advisory:
                raise ValueError("an advisory has no revision")

        unique(((row["deployment_id"], row["advisory_id"]) for row in rows["exposures"]
                if row["closed_day"] is None), "an open exposure")
        for row in rows["exposures"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("an exposure names an unknown deployment")
            advisory = advisory_by_id.get(row["advisory_id"])
            if advisory is None:
                raise ValueError("an exposure names an unknown advisory")
            if (row["ecosystem"], row["package"]) != (advisory["ecosystem"],
                                                      advisory["package"]):
                raise ValueError("an exposure disagrees with its advisory's package")
            if row["closed_day"] is not None and row["closed_day"] < row["opened_day"]:
                raise ValueError("an exposure closes before it opens")

        for row in rows["acceptances"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("an acceptance names an unknown deployment")
            if row["advisory_id"] not in advisory_by_id:
                raise ValueError("an acceptance names an unknown advisory")
            if row["from"] != row["day"] or row["until"] < row["day"]:
                raise ValueError("an acceptance has invalid days")

        unique((row["seq"] for row in rows["request_days"]), "a request day")
        for row in rows["request_days"]:
            if row["day"] < 0 or row["seq"] < 0:
                raise ValueError("a request day is invalid")

        unique((row["day"] for row in rows["plans"]), "a plan day")
        for row in rows["plans"]:
            for upgrade in row["upgrades"]:
                if set(upgrade) != {"deployment_id", "ecosystem", "package", "version"}:
                    raise ValueError("a plan upgrade is not one of this service's")
                if upgrade["deployment_id"] not in deployment_ids:
                    raise ValueError("a plan upgrade names an unknown deployment")
                check_version(upgrade["ecosystem"], upgrade["version"], "plan upgrade")

        unique(((row["deployment_id"], row["from"], row["until"], row["day"])
                for row in rows["freezes"]), "a freeze")
        for row in rows["freezes"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("a freeze names an unknown deployment")
            if not 0 <= row["day"] <= row["from"] <= row["until"]:
                raise ValueError("a freeze has invalid days")

        unique(((row["kind"], row["ref"], row["key"]) for row in rows["idempotency"]),
               "an idempotency key")

        meta = rows["meta"]
        for key in ("as_of_floor", "scan_floor", "known_floor"):
            if type(meta.get(key)) is not int or meta[key] < 0:
                raise ValueError(f"{key} is not an export's")
            if meta[key] > meta["highest_day"]:
                raise ValueError(f"{key} is beyond the highest day")

    @staticmethod
    def _check_entry(entry: dict, check_version, what: str) -> None:
        if set(entry) != {"ecosystem", "package", "version"}:
            raise ValueError(f"a {what} is not one of this service's")
        check_version(entry["ecosystem"], entry["version"], what)
