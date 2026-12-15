"""Durable state for the Exposure service.

One SQLite database in WAL mode. Every accepted request commits before its response
leaves the process, so a container killed without warning still answers from the same
state afterwards (spec stage-1 §2, §12, §13).

The database is also the export document's only source: `export()` reads every table
and `import_document()` replaces every table in one transaction.
"""
from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import threading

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

CREATE TABLE IF NOT EXISTS releases (
    package TEXT NOT NULL,
    version TEXT NOT NULL,
    day     INTEGER NOT NULL,
    seq     INTEGER NOT NULL,
    PRIMARY KEY (package, version));

CREATE TABLE IF NOT EXISTS advisories (
    advisory_id   TEXT PRIMARY KEY,
    package       TEXT NOT NULL,
    ranges        TEXT NOT NULL,
    severity      INTEGER NOT NULL,
    likelihood    INTEGER NOT NULL,
    published_day INTEGER NOT NULL,
    exploited_day INTEGER,
    seq           INTEGER NOT NULL);

CREATE INDEX IF NOT EXISTS advisories_by_package ON advisories (package);

CREATE TABLE IF NOT EXISTS exposures (
    deployment_id TEXT NOT NULL,
    advisory_id   TEXT NOT NULL,
    package       TEXT NOT NULL,
    version       TEXT NOT NULL,
    opened_day    INTEGER NOT NULL,
    fix_by        INTEGER NOT NULL,
    PRIMARY KEY (deployment_id, advisory_id));

CREATE TABLE IF NOT EXISTS plans (
    day      INTEGER PRIMARY KEY,
    slots    INTEGER NOT NULL,
    upgrades TEXT NOT NULL,
    seq      INTEGER NOT NULL);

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

# Deletion order for reset and import: no foreign keys, so any order works.
TABLES = ("idempotency", "plans", "exposures", "advisories", "releases", "scans",
          "settings", "deployments", "tokens_seen", "tokens", "teams", "meta")

FORMAT = "exposure-state"
FORMAT_VERSION = 1


def _int_or_none(value) -> bool:
    return value is None or type(value) is int


def _matches(value, kind) -> bool:
    """Whether `value` has the type `kind` names: exact for int and str, so `True` is
    not an int and `0` is still an int."""
    if kind is str:
        return type(value) is str
    if kind is int:
        return type(value) is int
    if kind is list:
        return isinstance(value, list)
    if kind is dict:
        return isinstance(value, dict)
    return bool(kind(value))


# The shape every export row must have, so an import of a foreign document fails
# cleanly instead of half-loading (spec §13).
ROW_SPECS = {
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
    "exposures": {"deployment_id": str, "advisory_id": str, "package": str, "version": str,
                  "opened_day": int, "fix_by": int},
    "plans": {"day": int, "slots": int, "upgrades": list, "seq": int},
    "idempotency": {"kind": str, "ref": str, "key": str, "path": str, "body": str,
                    "status": int, "response": str},
}
JSON_COLUMNS = {
    "deployments": ("windows", "packages"),
    "settings": ("windows",),
    "scans": ("packages",),
    "advisories": ("ranges",),
    "plans": ("upgrades",),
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

    # ---- reads and writes ---------------------------------------------------------

    def read(self, sql: str, args: tuple = ()) -> list[dict]:
        """Read-only query on a per-thread connection.

        In WAL mode a reader sees the last committed state and never a half-written
        transaction, so GET endpoints can run in parallel without taking the write
        lock. Everything inside a transaction must use `one`/`all` instead: a read
        connection would not see the transaction's own changes.
        """
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self._path, check_same_thread=True, isolation_level=None)
            conn.row_factory = sqlite3.Row
            self._local.conn = conn
        return [dict(row) for row in conn.execute(sql, args).fetchall()]

    def read_one(self, sql: str, args: tuple = ()) -> dict | None:
        """The first row of a read-only query, or None."""
        rows = self.read(sql, args)
        return rows[0] if rows else None

    def all(self, sql: str, args: tuple = ()) -> list[dict]:
        """Every row of `sql`, as dicts."""
        with self._lock:
            return [dict(row) for row in self._db.execute(sql, args).fetchall()]

    def one(self, sql: str, args: tuple = ()) -> dict | None:
        """The first row of `sql`, or None."""
        with self._lock:
            row = self._db.execute(sql, args).fetchone()
            return dict(row) if row is not None else None

    def run(self, sql: str, args: tuple = ()) -> None:
        """Execute one statement."""
        with self._lock:
            self._db.execute(sql, args)

    @contextlib.contextmanager
    def held(self):
        """Hold the state lock: a reader that needs a consistent multi-query view."""
        with self._lock:
            yield

    @contextlib.contextmanager
    def tx(self):
        """One write transaction: committed on success, rolled back on any exception.

        The commit is what makes a response durable; every mutating request runs
        inside this.
        """
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def next_seq(self) -> int:
        """A new monotonic sequence number, for ordering rows written on one day."""
        with self._lock:
            row = self._db.execute("SELECT value FROM meta WHERE key='seq'").fetchone()
            value = int(row["value"]) + 1
            self._db.execute("UPDATE meta SET value=? WHERE key='seq'", (str(value),))
            return value

    def meta_int(self, key: str, default: int = 0) -> int:
        """An integer from the meta table."""
        row = self.one("SELECT value FROM meta WHERE key=?", (key,))
        return int(row["value"]) if row is not None else default

    def meta_set(self, key: str, value: int) -> None:
        """Write an integer to the meta table."""
        self.run("INSERT INTO meta (key, value) VALUES (?, ?) "
                 "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, str(value)))

    def clear(self) -> None:
        """Empty every table. Call inside a transaction."""
        for table in TABLES:
            self._db.execute(f"DELETE FROM {table}")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('highest_day', '0')")
        self._db.execute("INSERT INTO meta (key, value) VALUES ('seq', '0')")

    # ---- state transfer (spec §13) ------------------------------------------------

    def export(self) -> dict:
        """The whole state as one JSON-serialisable document."""
        doc: dict = {"format": FORMAT, "version": FORMAT_VERSION}
        for table, spec in ROW_SPECS.items():
            columns = ", ".join(spec)
            rows = self.all(f"SELECT {columns} FROM {table}")
            for row in rows:
                for column in JSON_COLUMNS.get(table, ()):
                    row[column] = json.loads(row[column])
            doc[table] = rows
        doc["tokens_seen"] = [row["token"] for row in
                              self.all("SELECT token FROM tokens_seen ORDER BY token")]
        doc["meta"] = {"highest_day": self.meta_int("highest_day"),
                       "seq": self.meta_int("seq")}
        return doc

    def import_document(self, doc) -> None:
        """Replace all state with `doc`, which must be one of this service's exports.

        Raises ValueError for anything else, before touching a row, so a refused
        import changes nothing.
        """
        rows = self._validated(doc)
        try:
            with self.tx():
                self.clear()
                for table, spec in ROW_SPECS.items():
                    columns = list(spec)
                    placeholders = ", ".join("?" for _ in columns)
                    statement = (f"INSERT INTO {table} ({', '.join(columns)}) "
                                 f"VALUES ({placeholders})")
                    for row in rows[table]:
                        values = [json.dumps(row[column])
                                  if column in JSON_COLUMNS.get(table, ())
                                  else row[column] for column in columns]
                        self.run(statement, tuple(values))
                for token in rows["tokens_seen"]:
                    self.run("INSERT INTO tokens_seen (token) VALUES (?)", (token,))
                self.meta_set("highest_day", rows["meta"]["highest_day"])
                self.meta_set("seq", rows["meta"]["seq"])
        except sqlite3.IntegrityError as exc:
            # A duplicate key the consistency checks missed still changes nothing.
            raise ValueError(f"the document is inconsistent: {exc}") from None

    @staticmethod
    def _validated(doc) -> dict:
        """The document's rows, or ValueError naming the first thing wrong with it."""
        if not isinstance(doc, dict):
            raise ValueError("an export document is a JSON object")
        if doc.get("format") != FORMAT or doc.get("version") != FORMAT_VERSION:
            raise ValueError("this is not an export document from this service")
        expected = set(ROW_SPECS) | {"tokens_seen", "meta", "format", "version"}
        if set(doc) != expected:
            raise ValueError("the document's fields are not an export's")
        rows = {}
        for table, spec in ROW_SPECS.items():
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
        if not isinstance(meta, dict) or set(meta) != {"highest_day", "seq"} \
                or type(meta["highest_day"]) is not int or meta["highest_day"] < 0 \
                or type(meta["seq"]) is not int or meta["seq"] < 0:
            raise ValueError("meta is not an export's")
        rows["meta"] = meta
        Store._consistent(rows)
        return rows

    @staticmethod
    def _consistent(rows: dict) -> None:
        """Refuse a shape-valid document whose rows contradict each other.

        Every export this service writes satisfies these, so a document that does not
        was not produced by it (spec §13).
        """

        def unique(values, what: str) -> None:
            seen = set()
            for value in values:
                if value in seen:
                    raise ValueError(f"{what} repeats")
                seen.add(value)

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
            if not all(isinstance(name, str) and isinstance(version, str)
                       for name, version in row["packages"].items()):
                raise ValueError("a deployment's packages are not name/version strings")

        unique(((row["deployment_id"], row["day"], row["seq"]) for row in rows["settings"]),
               "a setting")
        for row in rows["settings"]:
            if row["deployment_id"] not in deployment_ids or row["day"] < 0 or row["seq"] < 0:
                raise ValueError("a setting names an unknown deployment or a bad day")
        for row in rows["scans"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("a scan names an unknown deployment")

        unique(((row["package"], row["version"]) for row in rows["releases"]),
               "a release")
        unique((row["advisory_id"] for row in rows["advisories"]), "an advisory id")
        advisory_ids = {row["advisory_id"] for row in rows["advisories"]}

        unique(((row["deployment_id"], row["advisory_id"]) for row in rows["exposures"]),
               "an exposure")
        for row in rows["exposures"]:
            if row["deployment_id"] not in deployment_ids:
                raise ValueError("an exposure names an unknown deployment")
            if row["advisory_id"] not in advisory_ids:
                raise ValueError("an exposure names an unknown advisory")

        unique((row["day"] for row in rows["plans"]), "a plan day")
        unique(((row["kind"], row["ref"], row["key"]) for row in rows["idempotency"]),
               "an idempotency key")
