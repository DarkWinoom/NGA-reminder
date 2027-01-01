"""SQLite persistence.

One file holds everything: subscriptions, the floors we have already seen,
the notification history and the NGA credentials.

Every public method opens its own short-lived connection, which keeps the
store safe to use from both the request thread and the polling thread without
extra locking. WAL mode makes the concurrent read/write mix cheap.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from itertools import chain, groupby
from pathlib import Path
from typing import Any

from .models import Floor, Subscription
from .nga.bbcode import extract_quotes, to_display_text

SCHEMA = """
CREATE TABLE IF NOT EXISTS subscription (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    tid             INTEGER NOT NULL,
    author_uid      INTEGER NOT NULL,
    author_name     TEXT    NOT NULL DEFAULT '',
    title           TEXT    NOT NULL DEFAULT '',
    alias           TEXT    NOT NULL DEFAULT '',
    color           TEXT    NOT NULL DEFAULT '',
    enabled         INTEGER NOT NULL DEFAULT 1,
    last_pid        INTEGER NOT NULL DEFAULT 0,
    initialized     INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT,
    created_at      TEXT    NOT NULL,
    UNIQUE (tid, author_uid)
);

CREATE TABLE IF NOT EXISTS thread_view (
    tid INTEGER PRIMARY KEY,
    owner_id INTEGER REFERENCES subscription(id) ON DELETE SET NULL,
    label TEXT NOT NULL DEFAULT '',
    artwork INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS seen_post (
    subscription_id INTEGER NOT NULL,
    pid             INTEGER NOT NULL,
    lou             INTEGER NOT NULL DEFAULT 0,
    ts              INTEGER NOT NULL DEFAULT 0,
    content         TEXT    NOT NULL DEFAULT '',
    quote_text      TEXT    NOT NULL DEFAULT '',
    notified        INTEGER NOT NULL DEFAULT 0,
    collected       INTEGER NOT NULL DEFAULT 0,
    read_at         TEXT,
    created_at      TEXT    NOT NULL,
    PRIMARY KEY (subscription_id, pid)
);

CREATE TABLE IF NOT EXISTS notification_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id INTEGER NOT NULL,
    pid             INTEGER NOT NULL,
    title           TEXT    NOT NULL DEFAULT '',
    summary         TEXT    NOT NULL DEFAULT '',
    quote_text      TEXT    NOT NULL DEFAULT '',
    delivered       INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seen_sub ON seen_post (subscription_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_notif_created ON notification_log (created_at DESC);
"""

#: Columns added after the first release; applied to existing databases.
MIGRATIONS: dict[str, dict[str, str]] = {
    "thread_view": {"pinned": "INTEGER NOT NULL DEFAULT 0"},
    "subscription": {
        "alias": "TEXT NOT NULL DEFAULT ''",
        "color": "TEXT NOT NULL DEFAULT ''",
    },
    "seen_post": {
        "quote_text": "TEXT NOT NULL DEFAULT ''",
        "delivered": "INTEGER NOT NULL DEFAULT 0",
        "collected": "INTEGER NOT NULL DEFAULT 0",
        # 真实楼层号与所在页。NGA 带 authorid 过滤时会重编 lou，
        # 这里存的是「不带过滤」时拿到的真身，见 nga/floors.py。
        "floor_no": "INTEGER NOT NULL DEFAULT 0",
        "floor_page": "INTEGER NOT NULL DEFAULT 0",
    },
    "notification_log": {
        "quote_text": "TEXT NOT NULL DEFAULT ''",
    },
}

#: kv keys
VIEW_SINCE_KEY = "view_since"
POLL_INTERVAL_KEY = "poll_interval"
#: 用户手动设过订阅时间之后，启动就不再重置它
VIEW_SINCE_PINNED_KEY = "view_since_pinned"
#: 订阅时间被设到未来时，抓取冻结到那一刻；到点自动恢复
RESUME_AT_KEY = "resume_at"


def _now() -> str:
    """The current time as a sortable ISO-8601 string.

    The precision matters: the visible window is compared against these
    timestamps, so truncating to whole seconds would let floors recorded in the
    very same second as a start-up or a "clear" slip into the list -- exactly
    the history the window is supposed to hide.
    """
    return datetime.now(UTC).isoformat()


def _since_epoch(since: str | None) -> int | None:
    """The subscription time as a Unix timestamp (``None`` = no window).

    The window is about the **posting** time, not about the moment we happened
    to write the floor down.  Those are far apart: a gap back-fill writes
    yesterday's floors into the ledger today, so comparing against the write
    time would let replies from before the subscription time into the list --
    exactly the history the window is meant to hide.
    """
    if not since:
        return None
    try:
        moment = datetime.fromisoformat(since)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return int(moment.timestamp())


def _parse_cursor(value: str) -> tuple[str, int]:
    """Split a feed cursor into ``(created_at, pid)``.

    The cursor is ``"<收录时间>|<pid>"``.  A broken cursor is ignored rather
    than raising: a malformed query string should not take the feed down.

    The timestamp ends with ``+00:00`` and a ``+`` in a query string decodes
    to a space -- so a client that did not encode it hands us
    ``"… 00:00"``.  Put the ``+`` back, otherwise the comparison against the
    stored timestamps would silently match nothing.
    """
    stamp, _, raw_pid = str(value).partition("|")
    stamp = stamp.strip()
    if " " in stamp:
        head, _, tail = stamp.rpartition(" ")
        if tail and tail[0].isdigit():
            stamp = f"{head}+{tail}"
    try:
        pid = int(raw_pid)
    except (TypeError, ValueError):
        pid = 0
    return stamp, pid


def _reply_filter(query: str, args: list[Any]) -> str:
    """Share the same literal search and exact floor syntax in both views."""
    query = query.strip()
    if query.startswith("#") and query[1:].isdecimal():
        args.append(min(int(query[1:]), 2**63 - 1))
        return " AND p.floor_no=? AND p.floor_no>0"
    if query:
        args.append(query.lower())
        return " AND matches_reply(p.content,p.quote_text,?)"
    return ""


class ThreadChanged(Exception):
    """The confirmed thread no longer matches the current subscriptions."""


class DuplicateSubscription(Exception):
    """A create-only request conflicts with an existing thread/user pair."""


class Store:
    """All persistence for the application."""

    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._memory_conn: sqlite3.Connection | None = None
        if str(self.path) == ":memory:":
            self._memory_conn = self._new_connection()
        self.init_schema()

    # -- plumbing ---------------------------------------------------------

    def _new_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.create_function(
            "matches_reply", 3,
            lambda body, ref, term: term in ref.lower() or term in to_display_text(body).lower(),
            deterministic=True,
        )
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _connect(self) -> sqlite3.Connection:
        if self._memory_conn is not None:
            return self._memory_conn
        return self._new_connection()

    def close(self) -> None:
        if self._memory_conn is not None:
            self._memory_conn.close()
            self._memory_conn = None

    def init_schema(self) -> None:
        conn = self._connect()
        with conn:
            conn.executescript(SCHEMA)
        self._migrate()

    def _migrate(self) -> None:
        """Add columns that were introduced after the database was created."""
        conn = self._connect()
        for table, columns in MIGRATIONS.items():
            existing = {
                row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
            }
            for name, ddl in columns.items():
                if name not in existing:
                    with conn:
                        conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")

    # -- subscriptions ----------------------------------------------------

    def list_subscriptions(self, *, enabled_only: bool = False) -> list[Subscription]:
        sql = "SELECT * FROM subscription"
        if enabled_only:
            sql += " WHERE enabled = 1"
        sql += " ORDER BY id"
        conn = self._connect()
        rows = conn.execute(sql).fetchall()
        return [self._row_to_subscription(r) for r in rows]

    def get_subscription(self, sub_id: int) -> Subscription | None:
        conn = self._connect()
        row = conn.execute("SELECT * FROM subscription WHERE id = ?", (sub_id,)).fetchone()
        return self._row_to_subscription(row) if row else None

    def export_options(self) -> list[dict]:
        """The download covers the entire local archive, regardless of view_since."""
        rows = self._connect().execute(
            """
            SELECT s.id, s.tid, s.author_uid, s.author_name, s.alias, s.color, s.title,
                   v.label, v.artwork,
                   (SELECT COUNT(*) FROM seen_post p WHERE p.subscription_id=s.id) AS total
            FROM subscription s LEFT JOIN thread_view v ON v.tid=s.tid
            ORDER BY s.id
            """
        )
        return [dict(row) for row in rows]

    def subscription_export(
        self, ids: list[int], *, chronological: bool = False, sample: int = 0
    ) -> dict[int, tuple[Subscription, list[dict]]]:
        """Read the selected subscriptions and all saved replies in one SQLite snapshot."""
        placeholders = ",".join("?" for _ in ids)
        reply_columns = ("pid", "floor_no", "floor_page", "ts", "content", "quote_text")
        conn = self._connect()
        direction = "ASC" if chronological else "DESC"
        # Limit before loading the text of a preview, including for large archives.
        subset = ""
        if sample:
            subset = f"""AND p.rowid IN (
                SELECT rowid FROM seen_post WHERE subscription_id=s.id
                ORDER BY ts {direction}, pid {direction} LIMIT ?
            )"""
        rows = conn.execute(
            f"""
            SELECT s.*, p.pid, p.floor_no, p.floor_page, p.ts, p.content, p.quote_text
            FROM subscription s
            LEFT JOIN seen_post p ON p.subscription_id = s.id {subset}
            WHERE s.id IN ({placeholders})
            ORDER BY s.id, p.ts {direction}, p.pid {direction}
            """,
            [sample, *ids] if sample else ids,
        )
        result = {}
        for sub_id, group in groupby(rows, key=lambda row: row["id"]):
            first = next(group)
            subscription = self._row_to_subscription(first)
            replies = [
                {column: row[column] for column in reply_columns}
                for row in chain((first,), group)
                if row["pid"] is not None
            ]
            result[sub_id] = (subscription, replies)
        return result

    def initialized(self, sub_id: int) -> bool:
        """Whether the subscription has already been baselined."""
        sub = self.get_subscription(sub_id)
        return bool(sub and sub.initialized)

    def upsert_subscription(
        self,
        tid: int,
        author_uid: int,
        *,
        author_name: str = "",
        title: str = "",
        alias: str = "",
        color: str = "",
        create_only: bool = False,
    ) -> Subscription:
        """Create a subscription, or refresh the metadata of an existing one.

        The same ``(tid, author_uid)`` pair is never duplicated: adding it a
        second time updates metadata unless create_only requests a strict insert.
        """
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                INSERT INTO subscription
                    (tid, author_uid, author_name, title, alias, color, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tid, author_uid) DO UPDATE SET
                    author_name = CASE WHEN excluded.author_name != ''
                                       THEN excluded.author_name
                                       ELSE subscription.author_name END,
                    title = CASE WHEN excluded.title != ''
                                 THEN excluded.title
                                 ELSE subscription.title END,
                    alias = CASE WHEN excluded.alias != ''
                                 THEN excluded.alias
                                 ELSE subscription.alias END,
                    color = CASE WHEN excluded.color != ''
                                 THEN excluded.color
                                 ELSE subscription.color END
                WHERE NOT ?
                """,
                (tid, author_uid, author_name, title, alias, color, _now(), create_only),
            )
            if create_only and not cur.rowcount:
                raise DuplicateSubscription
        row = conn.execute(
            "SELECT * FROM subscription WHERE tid = ? AND author_uid = ?", (tid, author_uid)
        ).fetchone()
        return self._row_to_subscription(row)

    @staticmethod
    def _thread_ids(conn: sqlite3.Connection, tid: int) -> set[int]:
        return {r[0] for r in conn.execute("SELECT id FROM subscription WHERE tid=?", (tid,))}

    def thread_uids(self, tid: int) -> set[int]:
        rows = self._connect().execute("SELECT author_uid FROM subscription WHERE tid=?", (tid,))
        return {row[0] for row in rows}

    def copy_thread(
        self, tid: int, target: int, colors: dict[int, str], existing: set[int],
        title: str = "",
    ) -> list[int]:
        conn = self._connect()
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if (not colors or tid == target or self._thread_ids(conn, tid) != colors.keys()
                    or self._thread_ids(conn, target) != existing):
                raise ThreadChanged
            created = []
            now = _now()
            for row in conn.execute("SELECT * FROM subscription WHERE tid=? ORDER BY id", (tid,)):
                cur = conn.execute(
                    """INSERT INTO subscription
                       (tid,author_uid,author_name,alias,color,created_at,title)
                       VALUES (?,?,?,?,?,?,?) ON CONFLICT(tid,author_uid) DO NOTHING""",
                    (target, row["author_uid"], row["author_name"], row["alias"],
                     row["color"] or colors[row["id"]], now, title),
                )
                if cur.rowcount:
                    created.append(cur.lastrowid)
            if created:
                # Match by UID, including an owner already subscribed in the target.
                conn.execute(
                    """INSERT INTO thread_view(tid, owner_id, artwork)
                       SELECT dest.tid, dest.id, dest.tid % 5
                       FROM thread_view v
                       JOIN subscription src ON src.id=v.owner_id AND src.tid=v.tid
                       JOIN subscription dest ON dest.author_uid=src.author_uid
                       WHERE v.tid=? AND dest.tid=?
                       ON CONFLICT(tid) DO UPDATE SET owner_id=excluded.owner_id
                       WHERE thread_view.owner_id IS NULL""",
                    (tid, target),
                )
            return created

    @staticmethod
    def _thread_count(conn: sqlite3.Connection, tid: int) -> int:
        return conn.execute(
            """SELECT COUNT(*) FROM seen_post p JOIN subscription s
               ON s.id=p.subscription_id WHERE s.tid=?""", (tid,),
        ).fetchone()[0]

    def thread_reply_count(self, tid: int) -> int:
        return self._thread_count(self._connect(), tid)

    def delete_thread(self, tid: int, ids: set[int], replies: int) -> None:
        conn = self._connect()
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if (not ids or self._thread_ids(conn, tid) != ids
                    or self._thread_count(conn, tid) != replies):
                raise ThreadChanged
            for table in ("seen_post", "notification_log"):
                conn.execute(
                    f"DELETE FROM {table} WHERE subscription_id IN "
                    "(SELECT id FROM subscription WHERE tid=?)", (tid,),
                )
            conn.execute("DELETE FROM thread_view WHERE tid=?", (tid,))
            conn.execute("DELETE FROM subscription WHERE tid=?", (tid,))

    def delete_subscription(self, sub_id: int) -> bool:
        conn = self._connect()
        with conn:
            cur = conn.execute("DELETE FROM subscription WHERE id = ?", (sub_id,))
            conn.execute("DELETE FROM thread_view WHERE tid NOT IN (SELECT tid FROM subscription)")
            conn.execute("DELETE FROM seen_post WHERE subscription_id = ?", (sub_id,))
            conn.execute("DELETE FROM notification_log WHERE subscription_id = ?", (sub_id,))
        return cur.rowcount > 0

    def set_enabled(self, sub_id: int, enabled: bool) -> bool:
        conn = self._connect()
        with conn:
            cur = conn.execute(
                "UPDATE subscription SET enabled = ? WHERE id = ?", (1 if enabled else 0, sub_id)
            )
        return cur.rowcount > 0

    def update_subscription_meta(
        self,
        sub_id: int,
        *,
        title: str | None = None,
        author_name: str | None = None,
        alias: str | None = None,
        color: str | None = None,
        last_pid: int | None = None,
        checked: bool = False,
        initialized: bool | None = None,
    ) -> None:
        sets: list[str] = []
        args: list[Any] = []
        if title is not None and title:
            sets.append("title = ?")
            args.append(title)
        if author_name is not None and author_name:
            sets.append("author_name = ?")
            args.append(author_name)
        if alias is not None:
            sets.append("alias = ?")
            args.append(alias)
        if color is not None:
            sets.append("color = ?")
            args.append(color)
        if last_pid is not None:
            sets.append("last_pid = ?")
            args.append(last_pid)
        if checked:
            sets.append("last_checked_at = ?")
            args.append(_now())
        if initialized is not None:
            sets.append("initialized = ?")
            args.append(1 if initialized else 0)
        if not sets:
            return
        args.append(sub_id)
        conn = self._connect()
        with conn:
            conn.execute(f"UPDATE subscription SET {', '.join(sets)} WHERE id = ?", args)

    def mark_initialized(self, sub_id: int, last_pid: int) -> None:
        """Mark the subscription as baselined and remember the high-water mark."""
        self.update_subscription_meta(sub_id, last_pid=last_pid, initialized=True)

    def reset_subscription_baseline(self, sub_id: int) -> None:
        """Forget the baseline: the next fetch cuts the backlog again.

        The subscription time is "from when do I care" -- when it moves
        backwards the floors that were swallowed by the old baseline have to
        become reportable again.  Clearing the high-water mark makes the next
        fetch treat the thread as if the subscription were brand new.
        """
        conn = self._connect()
        with conn:
            conn.execute(
                "UPDATE subscription SET initialized = 0, last_pid = 0 WHERE id = ?",
                (sub_id,),
            )

    def mark_post_notified(
        self, subscription_id: int, pid: int, *, quote_text: str, floor_no: int, floor_page: int
    ) -> int:
        """Flag an already recorded floor as reported.

        Returns how many rows changed: ``0`` means it had been reported
        before, so it must not be notified a second time.
        """
        conn = self._connect()
        with conn:
            cur = conn.execute(
                "UPDATE seen_post SET notified = 1, "
                "quote_text = COALESCE(NULLIF(?, ''), quote_text), "
                "floor_no = COALESCE(NULLIF(?, 0), floor_no), "
                "floor_page = COALESCE(NULLIF(?, 0), floor_page) "
                "WHERE subscription_id = ? AND pid = ? AND notified = 0",
                (quote_text, floor_no, floor_page, subscription_id, pid),
            )
            return cur.rowcount

    # -- posts ------------------------------------------------------------

    def has_seen(self, subscription_id: int, pid: int) -> bool:
        conn = self._connect()
        row = conn.execute(
            "SELECT 1 FROM seen_post WHERE subscription_id = ? AND pid = ?",
            (subscription_id, pid),
        ).fetchone()
        return row is not None

    def record_post(
        self,
        subscription_id: int,
        floor: Floor,
        *,
        notified: bool = False,
        quote_text: str = "",
        floor_no: int = 0,
        floor_page: int = 0,
    ) -> bool:
        """Record a floor. Returns ``False`` if it was already known.

        ``floor_no`` / ``floor_page`` are the reply's real position inside the
        thread (the ``#1234`` NGA shows and the page it lives on).  They stay
        ``0`` when the position could not be resolved -- see
        :mod:`nga_reminder.nga.floors`.
        """
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO seen_post
                    (subscription_id, pid, lou, floor_no, floor_page, ts, content,
                     quote_text, notified, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    subscription_id,
                    floor.pid,
                    floor.lou,
                    floor_no,
                    floor_page,
                    floor.timestamp,
                    floor.content,
                    quote_text,
                    1 if notified else 0,
                    _now(),
                ),
            )
        return cur.rowcount > 0

    def list_posts(
        self, subscription_id: int, limit: int = 50, *, since: str | None = None, before: str = ""
    ) -> list[dict]:
        """List the floors recorded for a subscription, newest first.

        ``since`` hides everything posted before it -- that is how "the list
        only holds what arrived since startup / since the last clear" is
        implemented without losing the de-duplication ledger.  When it is not
        given the current view window is used, so a caller can never leak old
        floors by forgetting the argument.
        """
        since = self.get_view_since() if since is None else since
        bound = _since_epoch(since)
        sql = """
            SELECT pid, lou, floor_no, floor_page, ts, content, quote_text,
                   notified, collected, delivered, read_at, created_at
            FROM seen_post WHERE subscription_id = ?
        """
        args: list[Any] = [subscription_id]
        if bound is not None:
            sql += " AND ts >= ?"
            args.append(bound)
        if before:
            stamp, pid = _parse_cursor(before)
            if stamp:
                sql += " AND (ts, pid) < (?, ?)"
                args.extend([stamp, pid])
        sql += " ORDER BY ts DESC, pid DESC LIMIT ?"
        args.append(limit)
        conn = self._connect()
        rows = conn.execute(sql, args).fetchall()
        return [dict(r) for r in rows]

    def thread_details(self) -> dict[int, dict]:
        """Latest visible preview and preferences for every subscription in one query."""
        bound = _since_epoch(self.get_view_since())
        rows = self._connect().execute(
            """
            SELECT s.id, v.owner_id, COALESCE(v.pinned,0) AS pinned, v.label, v.artwork,
                   p.pid, p.ts, p.delivered,
                   substr(p.content, 1, 300) AS preview,
                   u.pid AS unread_pid, u.ts AS unread_ts
              FROM subscription s
              LEFT JOIN thread_view v ON v.tid = s.tid
              LEFT JOIN seen_post u ON u.rowid = (
                  SELECT rowid FROM seen_post
                   WHERE subscription_id = s.id AND notified = 1 AND collected = 1
                     AND read_at IS NULL AND ts >= ?
                   ORDER BY ts, pid LIMIT 1
              )
              LEFT JOIN seen_post p ON p.rowid = (
                  SELECT rowid FROM seen_post
                   WHERE subscription_id = s.id AND notified = 1 AND collected = 1
                     AND ts >= ?
                   ORDER BY ts DESC, pid DESC LIMIT 1
              )
            """,
            (bound or 0, bound or 0),
        )
        return {row["id"]: dict(row) for row in rows}

    def update_thread_view(self, tid: int, fields: dict) -> bool:
        conn = self._connect()
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO thread_view(tid) SELECT tid FROM subscription WHERE tid=?",
                (tid,),
            )
            owner = fields.get("owner_id")
            if (
                owner is not None
                and not conn.execute(
                    "SELECT 1 FROM subscription WHERE id=? AND tid=?", (owner, tid)
                ).fetchone()
            ):
                return False
            for key in ("owner_id", "label", "artwork", "pinned"):
                if key in fields:
                    conn.execute(f"UPDATE thread_view SET {key}=? WHERE tid=?", (fields[key], tid))
            row = conn.execute("SELECT 1 FROM thread_view WHERE tid=?", (tid,)).fetchone()
            return row is not None

    def mark_thread(self, tid: int | None, undo: str = "") -> tuple[int, str]:
        # Undo matches exactly this write, never earlier receipts or later arrivals.
        stamp = _now()
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """UPDATE seen_post SET read_at=?
                   WHERE (? IS NULL OR subscription_id IN (SELECT id FROM subscription WHERE tid=?))
                     AND notified=1 AND collected=1 AND ts >= ? AND read_at IS ?""",
                (
                    None if undo else stamp,
                    tid,
                    tid,
                    _since_epoch(self.get_view_since()) or 0,
                    undo or None,
                ),
            )
        return cur.rowcount, stamp

    def mark_unread(self, sub_id: int, pid: int) -> int:
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """UPDATE seen_post SET read_at=NULL
                   WHERE subscription_id=? AND pid=? AND ts>=?
                     AND notified=1 AND collected=1 AND read_at IS NOT NULL""",
                (sub_id, pid, _since_epoch(self.get_view_since()) or 0),
            )
        return cur.rowcount

    def read_visible(self, tid: int, pids: list[int]) -> int:
        conn = self._connect()
        with conn:
            cur = conn.execute(
                f"""UPDATE seen_post SET read_at=?
                    WHERE subscription_id IN (SELECT id FROM subscription WHERE tid=?)
                    AND notified=1 AND collected=1 AND read_at IS NULL AND ts >= ?
                    AND pid IN ({",".join("?" for _ in pids)})""",
                (_now(), tid, _since_epoch(self.get_view_since()) or 0, *pids),
            )
        return cur.rowcount

    def attach_quote_targets(self, tid: int, items: list[dict]) -> None:
        """Only link unambiguous quotes to replies visible in the same conversation."""
        candidates = {}
        for item in items:
            if not item["quote_text"]:
                continue
            quotes = extract_quotes(item["content"])
            pid = quotes[0].pid if len(quotes) == 1 else None
            if pid and 0 < pid < 2**63 - 1 and pid != item["pid"]:
                candidates[item["pid"]] = pid
        if not candidates:
            return
        ids = set(candidates.values())
        rows = self._connect().execute(
            f"""SELECT p.pid FROM seen_post p JOIN subscription s ON s.id=p.subscription_id
                WHERE s.tid=? AND p.notified=1 AND p.collected=1 AND p.ts>=?
                AND p.pid IN ({",".join("?" for _ in ids)})""",
            (tid, _since_epoch(self.get_view_since()) or 0, *ids),
        )
        visible = {row["pid"] for row in rows}
        for item in items:
            target = candidates.get(item["pid"])
            if target in visible:
                item["quote_pid"] = target

    def search_replies(
        self,
        tid: int,
        *,
        query: str,
        members: list[int],
        start: int,
        end: int | None,
        ascending: bool,
        cursor: tuple[int, int] | None,
        limit: int,
    ) -> dict:
        """Search only the readable thread history, without floor backfill or read receipts."""
        conn = self._connect()
        where = """ FROM seen_post p JOIN subscription s ON s.id=p.subscription_id
                    WHERE s.tid=? AND p.notified=1 AND p.collected=1 AND p.ts>=?"""
        args: list[Any] = [tid, max(start, _since_epoch(self.get_view_since()) or 0)]
        if end is not None:
            where += " AND p.ts < ?"
            args.append(end)
        if members:
            where += f" AND p.subscription_id IN ({','.join('?' for _ in members)})"
            args.extend(members)
        where += _reply_filter(query, args)
        if cursor:
            op = ">" if ascending else "<"
            where += f" AND (p.ts,p.pid) {op} (?,?)"
            args.extend(cursor)
        direction = "ASC" if ascending else "DESC"
        count = "" if cursor else ", count(*) OVER() AS total"
        rows = conn.execute(
            "SELECT p.pid,p.ts,p.floor_no,p.subscription_id,p.content,p.quote_text"
            + count
            + where
            + f" ORDER BY p.ts {direction},p.pid {direction} LIMIT ?",
            (*args, limit + 1),
        ).fetchall()
        items = []
        for row in rows[:limit]:
            item = dict(row)
            item.pop("total", None)
            item["content"] = to_display_text(item["content"])
            items.append(item)
        return {
            "items": items,
            "total": None if cursor else (rows[0]["total"] if rows else 0),
            "next": [items[-1]["ts"], items[-1]["pid"]] if len(rows) > limit else None,
        }

    def around_post(
        self, tid: int, pid: int, radius: int = 15, *, subscription_id: int | None = None
    ) -> list[dict]:
        row = (
            self._connect()
            .execute(
                """SELECT ts, p.subscription_id FROM seen_post p
               JOIN subscription s ON p.subscription_id=s.id
               WHERE s.tid=? AND p.pid=? AND p.notified=1 AND p.collected=1 AND p.ts>=?""",
                (tid, pid, _since_epoch(self.get_view_since()) or 0),
            )
            .fetchone()
        )
        if not row or (subscription_id is not None and row["subscription_id"] != subscription_id):
            return []
        ts = row["ts"]
        head = self.list_feed(
            tid=tid, subscription_id=subscription_id, after=f"{ts}|{pid}", limit=radius + 1
        )
        tail = self.list_feed(
            tid=tid, subscription_id=subscription_id, before=f"{ts}|{pid + 1}", limit=radius + 2
        )
        page = head[-radius:] + tail[: radius + 1]
        if page:
            page[0]["has_newer"] = len(head) > radius
            page[-1]["has_older"] = len(tail) > radius + 1
        return page

    def list_feed(
        self,
        limit: int = 200,
        *,
        since: str | None = None,
        after: str = "",
        before: str = "",
        subscription_id: int | None = None,
        tid: int | None = None,
        query: str = "",
        unread: bool = False,
        by_post: bool = False,
    ) -> list[dict]:
        """The notification feed: one entry per collected floor.

        Rows carry the subscription metadata so the UI can render author,
        thread title and colour without a second round trip.  Only what has
        been *collected* -- see :meth:`collect_since` -- and falls inside the
        current window is returned, newest first so the freshest reply sits at
        the top of the list.

        ``after`` / ``before`` are cursors ("<收录时间>|<pid>") that drive the
        endless scroll: the UI asks for what is newer than the last item it
        has, or for what is older than the oldest one it has.  A cursor is
        used instead of an offset because new replies keep pushing the list
        around -- with an offset the page boundaries would drift.
        """
        since = self.get_view_since() if since is None else since
        sql = """
            SELECT p.pid, p.subscription_id, p.lou, p.floor_no, p.floor_page,
                   p.ts, p.content, p.quote_text,
                   p.delivered, p.created_at, p.read_at,
                   s.tid, s.author_uid, s.author_name, s.title, s.alias, s.color
            FROM seen_post p
            LEFT JOIN subscription s ON s.id = p.subscription_id
            WHERE p.notified = 1 AND p.collected = 1
        """
        args: list[Any] = []
        bound = _since_epoch(since)
        if bound is not None:
            sql += " AND p.ts >= ?"
            args.append(bound)
        if subscription_id is not None:
            sql += " AND p.subscription_id = ?"
            args.append(subscription_id)
        # A thread follows posting order even if authors were polled out of order.
        sql += _reply_filter(query, args)
        if unread:
            sql += " AND p.read_at IS NULL"
        order = "p.ts" if tid is not None or by_post else "p.created_at"
        if tid is not None:
            sql += " AND s.tid = ?"
            args.append(tid)
        for cursor, op in ((after, ">"), (before, "<")):
            if cursor:
                stamp, pid = _parse_cursor(cursor)
                if stamp:
                    sql += f" AND ({order}, p.pid) {op} (?, ?)"
                    args.extend([stamp, pid])
        # When scrolling back toward the present, take the nearest newer page,
        # then restore the newest-first order expected by the client.
        forward = tid is not None and bool(after)
        direction = "ASC" if forward else "DESC"
        sql += f" ORDER BY {order} {direction}, p.pid {direction} LIMIT ?"
        args.append(limit)
        conn = self._connect()
        rows = conn.execute(sql, args).fetchall()
        if forward:
            rows.reverse()
        return [dict(r) for r in rows]

    def set_post_floor(self, subscription_id: int, pid: int, floor_no: int, floor_page: int) -> int:
        """Write a reply's real position back into the ledger.

        ``floor_no`` is ``-1`` when the position was looked for and could not
        be found -- that marks the attempt so it is not repeated forever.
        """
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                UPDATE seen_post SET floor_no = ?, floor_page = ?
                WHERE subscription_id = ? AND pid = ?
                """,
                (floor_no, floor_page, subscription_id, pid),
            )
        return cur.rowcount

    def mark_posts_read(self, subscription_id: int) -> int:
        conn = self._connect()
        with conn:
            cur = conn.execute(
                "UPDATE seen_post SET read_at = ? WHERE subscription_id = ? AND read_at IS NULL",
                (_now(), subscription_id),
            )
        return cur.rowcount

    def unread_count(self, subscription_id: int, *, since: str | None = None) -> int:
        """How many collected floors of this subscription are still unread."""
        return self.unread_counts(since=since, subscription_id=subscription_id).get(
            subscription_id, 0
        )

    def unread_counts(
        self, *, since: str | None = None, subscription_id: int | None = None
    ) -> dict[int, int]:
        since = self.get_view_since() if since is None else since
        sql = """
            SELECT subscription_id, COUNT(*) AS n FROM seen_post
            WHERE notified = 1 AND collected = 1 AND read_at IS NULL
        """
        args: list[Any] = []
        if subscription_id is not None:
            sql += " AND subscription_id = ?"
            args.append(subscription_id)
        bound = _since_epoch(since)
        if bound is not None:
            sql += " AND ts >= ?"
            args.append(bound)
        conn = self._connect()
        rows = conn.execute(sql + " GROUP BY subscription_id", args).fetchall()
        return {row["subscription_id"]: row["n"] for row in rows}

    # -- view window -----------------------------------------------------

    def get_view_since(self) -> str:
        """Timestamp of the moment the visible feed starts."""
        return self.get_value(VIEW_SINCE_KEY) or ""

    def set_view_since(self, stamp: str) -> int:
        """Move the subscription time and collect whatever it now covers.

        Floors that were already alerted but never collected -- because they
        were outside the old window -- are pulled in here, oldest first.  Each
        floor is collected at most once, so moving the time back and forth
        never duplicates a reply.

        Setting the time by hand also *pins* it: from now on a restart keeps
        this moment instead of starting a fresh window.

        Returns how many floors were collected by this call.
        """
        self.set_value(VIEW_SINCE_KEY, stamp)
        self.set_value(VIEW_SINCE_PINNED_KEY, "1")
        self.sync_window_ledger()
        return self.collect_since(stamp)

    def is_view_since_pinned(self) -> bool:
        """Has the user picked a subscription time by hand?"""
        return self.get_value(VIEW_SINCE_PINNED_KEY) == "1"

    def get_resume_at(self) -> str:
        """The moment fetching is frozen until (empty when not frozen).

        A subscription time in the future means "do not start before then":
        the watcher stops sending requests and picks up again on its own once
        that moment has passed.
        """
        return self.get_value(RESUME_AT_KEY) or ""

    def set_resume_at(self, stamp: str | None) -> None:
        """Freeze fetching until ``stamp`` (pass ``None`` to unfreeze)."""
        if stamp:
            self.set_value(RESUME_AT_KEY, stamp)
        else:
            self.delete_value(RESUME_AT_KEY)

    def pending_resume(self, now: datetime) -> str | None:
        """The freeze deadline, if it is still ahead of ``now``.

        Once the moment has passed the freeze is over, so the record is
        dropped and ``None`` comes back -- fetching resumes by itself.
        """
        stamp = self.get_resume_at()
        if not stamp:
            return None
        try:
            moment = datetime.fromisoformat(stamp)
        except ValueError:
            return None
        if moment.tzinfo is None:
            moment = moment.astimezone()
        if moment <= now:
            self.set_resume_at(None)
            return None
        return stamp

    def clear_view(self) -> str:
        """Empty the list and start collecting from now on.

        This is what the "清空" button does: the subscription time becomes the
        current moment and stays that way across restarts.
        """
        stamp = self.reset_view()
        self.set_value(VIEW_SINCE_PINNED_KEY, "1")
        return stamp

    def collect_since(self, since: str) -> int:
        """Collect every alerted floor posted at or after ``since``.

        This is the "收录" step: it is idempotent (the ``collected`` flag stops
        a floor from being collected twice) and it walks the floors in
        chronological order.

        The cut is made on the **posting** time -- a floor that was written
        into the ledger today but posted before the subscription time does not
        belong in the window.
        """
        bound = _since_epoch(since)
        if bound is None:
            return 0
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                UPDATE seen_post SET collected = 1
                WHERE notified = 1 AND collected = 0 AND ts >= ?
                """,
                (bound,),
            )
            return cur.rowcount

    def sync_window_ledger(self) -> int:
        """Line the ledger up with the subscription time.

        Floors that were posted *before* the subscription time but were marked
        as "already alerted" are a leftover of the old bookkeeping: they were
        pulled in by a gap back-fill and reported even though they are older
        than the window the user asked for.  Marking them as not-alerted keeps
        the feed honest -- and if the user moves the subscription time back,
        those floors can still be reported (once) as they should be.
        """
        bound = _since_epoch(self.get_view_since())
        if bound is None:
            return 0
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                UPDATE seen_post SET notified = 0, collected = 0
                WHERE notified = 1 AND collected = 0 AND delivered = 0 AND ts > 0 AND ts < ?
                """,
                (bound,),
            )
            return cur.rowcount

    def collect_posts(self, subscription_id: int, pids: list[int]) -> int:
        """Mark freshly alerted floors as collected (they enter the feed)."""
        if not pids:
            return 0
        placeholders = ",".join("?" for _ in pids)
        conn = self._connect()
        with conn:
            cur = conn.execute(
                f"""
                UPDATE seen_post SET collected = 1
                WHERE subscription_id = ? AND pid IN ({placeholders})
                """,
                (subscription_id, *pids),
            )
            return cur.rowcount

    def reset_view(self) -> str:
        """Start a fresh feed: forget what was shown, keep the ledger.

        The de-duplication ledger (``seen_post``) must survive, otherwise the
        next poll would re-alert on every floor we have already reported.
        """
        stamp = _now()
        conn = self._connect()
        with conn:
            conn.execute("DELETE FROM notification_log")
            conn.execute("UPDATE seen_post SET collected = 0")
        self.set_value(VIEW_SINCE_KEY, stamp)
        return stamp

    def wipe_all(self) -> str:
        """Erase everything and go back to a fresh install.

        Deletes the subscriptions, the de-duplication ledger, the notification
        log and every setting -- including the stored NGA cookie.  What is left
        is the state of a tool that has just been started for the first time:
        no account, no subscriptions, nothing collected.

        Returns the fresh window start (now), so the feed starts empty without
        waiting for a restart.
        """
        conn = self._connect()
        with conn:
            conn.execute("DELETE FROM seen_post")
            conn.execute("DELETE FROM notification_log")
            conn.execute("DELETE FROM thread_view")
            conn.execute("DELETE FROM subscription")
            conn.execute("DELETE FROM kv")
        return self.reset_view()

    # -- notifications ----------------------------------------------------

    def log_notification(
        self,
        subscription_id: int,
        pid: int,
        title: str,
        summary: str,
        *,
        delivered: bool = False,
        quote_text: str = "",
        collected_pids: list[int] | None = None,
    ) -> int:
        conn = self._connect()
        with conn:
            cur = conn.execute(
                """
                INSERT INTO notification_log
                    (subscription_id, pid, title, summary, quote_text, delivered, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (subscription_id, pid, title, summary, quote_text, 1 if delivered else 0, _now()),
            )
            if collected_pids:
                placeholders = ",".join("?" for _ in collected_pids)
                conn.execute(
                    f"""
                    UPDATE seen_post SET collected = 1, delivered = MAX(delivered, ?)
                    WHERE subscription_id = ? AND pid IN ({placeholders})
                    """,
                    (int(delivered), subscription_id, *collected_pids),
                )
        return int(cur.lastrowid or 0)

    def list_notifications(self, limit: int = 50) -> list[dict]:
        conn = self._connect()
        rows = conn.execute(
            """
            SELECT n.*, s.tid, s.author_uid, s.author_name
            FROM notification_log n
            LEFT JOIN subscription s ON s.id = n.subscription_id
            ORDER BY n.created_at DESC, n.id DESC LIMIT ?
            """,
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]

    # -- key/value (credentials) -----------------------------------------

    def get_value(self, key: str) -> str | None:
        conn = self._connect()
        row = conn.execute("SELECT value FROM kv WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else None

    def set_value(self, key: str, value: str) -> None:
        conn = self._connect()
        with conn:
            conn.execute(
                "INSERT INTO kv (key, value) VALUES (?, ?) "
                "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    def delete_value(self, key: str) -> None:
        conn = self._connect()
        with conn:
            conn.execute("DELETE FROM kv WHERE key = ?", (key,))

    # -- helpers ----------------------------------------------------------

    @staticmethod
    def _row_to_subscription(row: sqlite3.Row) -> Subscription:
        def _dt(value: str | None) -> datetime | None:
            if not value:
                return None
            try:
                return datetime.fromisoformat(value)
            except ValueError:
                return None

        return Subscription(
            id=int(row["id"]),
            tid=int(row["tid"]),
            author_uid=int(row["author_uid"]),
            author_name=row["author_name"] or "",
            title=row["title"] or "",
            alias=row["alias"] or "",
            color=row["color"] or "",
            enabled=bool(row["enabled"]),
            last_pid=int(row["last_pid"]),
            initialized=bool(row["initialized"]),
            last_checked_at=_dt(row["last_checked_at"]),
            created_at=_dt(row["created_at"]),
        )

    def summary(self) -> dict:
        conn = self._connect()
        subs = conn.execute("SELECT COUNT(*) AS n FROM subscription").fetchone()["n"]
        posts = conn.execute("SELECT COUNT(*) AS n FROM seen_post").fetchone()["n"]
        bound = _since_epoch(self.get_view_since())
        sql = "SELECT COUNT(*) AS n FROM seen_post WHERE notified = 1 AND collected = 1"
        args: list[Any] = []
        if bound is not None:
            sql += " AND ts >= ?"
            args.append(bound)
        feed = conn.execute(sql, args).fetchone()["n"]
        return {"subscriptions": subs, "seen_posts": posts, "feed": feed}
