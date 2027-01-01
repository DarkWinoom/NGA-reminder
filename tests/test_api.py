"""Tests for the HTTP API."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta, timezone
from io import BytesIO
from urllib.parse import unquote
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from nga_reminder.api import create_app
from nga_reminder.config import Settings
from nga_reminder.models import Floor


class QuietNotifier:
    """测试里不要真的弹窗。"""

    def __init__(self):
        self.sent: list[tuple[str, str, str]] = []

    def notify(self, title: str, body: str, *, url: str = "") -> bool:
        self.sent.append((title, body, url))
        return True


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("NGA_DB_PATH", str(tmp_path / "api.db"))
    monkeypatch.setenv("NGA_OPEN_BROWSER", "0")
    settings = Settings()
    app = create_app(settings)
    with TestClient(app) as c:
        yield c


def test_status_reports_missing_credentials(client):
    res = client.get("/api/status")
    assert res.status_code == 200
    body = res.json()
    assert body["credentials_configured"] is False


def test_index_page_is_served(client):
    res = client.get("/")
    assert res.status_code == 200
    assert "NGA 提醒助手" in res.text


def test_static_files_are_served(client):
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/style.css").status_code == 200


def _download_name(response) -> str:
    prefix = "attachment; filename*=UTF-8''"
    disposition = response.headers["content-disposition"]
    assert disposition.startswith(prefix)
    return unquote(disposition.removeprefix(prefix))


def test_json_export_includes_saved_replies_outside_the_feed_window(client):
    store = client.app.state.nga.store
    sub = store.upsert_subscription(101, 22, alias="订阅用户", title="主题")
    store.record_post(
        sub.id,
        Floor(123, 2, 22, "", 1_700_000_000, "[b]保存的回复[/b]"),
        floor_no=42,
        floor_page=3,
    )

    started = datetime.now(UTC).replace(microsecond=0)
    res = client.post("/api/subscriptions/export", json={
        "subscription_ids": [sub.id, sub.id], "format": "json", "timezone_offset_minutes": 480,
    })

    assert res.status_code == 200
    filename = _download_name(res)
    assert filename.startswith("NGA提醒助手_订阅用户_") and filename.endswith(".json")
    stamp = filename.removeprefix("NGA提醒助手_订阅用户_").removesuffix(".json")
    assert len(stamp) == 14 and stamp.isdecimal()
    exported_at = datetime.strptime(stamp, "%Y%m%d%H%M%S").replace(
        tzinfo=timezone(timedelta(hours=8))
    )
    assert started <= exported_at <= datetime.now(UTC)
    data = res.json()
    assert data["subscription"]["alias"] == "订阅用户"
    assert data["replies"] == [{
        "pid": 123,
        "posted_at": "2023-11-14T22:13:20+00:00",
        "floor_no": 42,
        "page": 3,
        "content": "保存的回复",
        "quote_text": "",
        "url": "https://bbs.nga.cn/read.php?tid=101&page=3#pid123Anchor",
    }]


def test_xlsx_export_has_three_columns_and_one_row_per_reply(client):
    store = client.app.state.nga.store
    sub = store.upsert_subscription(101, 22, alias="用户A")
    store.record_post(sub.id, Floor(52, 2, 22, "", 1_700_000_000, "{=1+1}"))
    store.record_post(sub.id, Floor(51, 1, 22, "", 0, "长" * 33_000))

    res = client.post("/api/subscriptions/export", json={
        "subscription_ids": [sub.id], "format": "xlsx", "timezone_offset_minutes": 480,
    })

    assert res.status_code == 200
    assert res.headers["content-type"].endswith("spreadsheetml.sheet")
    assert _download_name(res).startswith("NGA提醒助手_用户A_")
    with ZipFile(BytesIO(res.content)) as workbook:
        assert "xl/worksheets/sheet2.xml" not in workbook.namelist()
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
    namespaces = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    rows = sheet.findall(".//x:row", namespaces)
    assert [row.attrib["r"] for row in rows] == ["1", "2", "3"]
    header = rows[0].findall("x:c/x:is/x:t", namespaces)
    assert [cell.text for cell in header] == ["订阅名称", "回复时间", "回复内容"]
    assert rows[1].findtext("x:c[@r='A2']/x:is/x:t", namespaces=namespaces) == "用户A"
    assert rows[1].findtext("x:c[@r='C2']/x:is/x:t", namespaces=namespaces) == "{=1+1}"
    assert rows[2].findtext("x:c[@r='C3']/x:is/x:t", namespaces=namespaces) == "长" * 32_766 + "…"
    time_value = rows[1].findtext("x:c[@r='B2']/x:v", namespaces=namespaces)
    excel_days = (datetime(2023, 11, 15, 6, 13, 20) - datetime(1899, 12, 30)).total_seconds()
    assert float(time_value) == pytest.approx(excel_days / 86_400, abs=1e-10, rel=0)
    assert sheet.find(".//x:f", namespaces) is None


@pytest.mark.parametrize("file_format", ["json", "xlsx"])
def test_multiple_subscriptions_export_one_file_each(client, file_format):
    store = client.app.state.nga.store
    first = store.upsert_subscription(101, 22, alias="用户/A")
    second = store.upsert_subscription(101, 33, alias="用户/A")
    store.set_enabled(second.id, False)

    res = client.post("/api/subscriptions/export", json={
        "subscription_ids": [second.id, first.id], "format": file_format,
    })

    assert res.status_code == 200
    assert res.headers["content-type"] == "application/zip"
    filename = _download_name(res)
    assert filename.startswith("NGA提醒助手_") and filename.endswith(".zip")
    stamp = filename.removeprefix("NGA提醒助手_").removesuffix(".zip")
    assert len(stamp) == 14 and stamp.isdecimal()
    datetime.strptime(stamp, "%Y%m%d%H%M%S")
    first_entry = f"NGA提醒助手_用户_A_{stamp}.{file_format}"
    with ZipFile(BytesIO(res.content)) as archive:
        assert archive.namelist() == [
            first_entry, f"NGA提醒助手_用户_A（2）_{stamp}.{file_format}",
        ]
        assert archive.testzip() is None
        if file_format == "xlsx":
            with ZipFile(BytesIO(archive.read(first_entry))) as workbook:
                assert "xl/worksheets/sheet1.xml" in workbook.namelist()


def test_thread_export_selection_and_preview(client):
    store = client.app.state.nga.store
    a, b, c = [store.upsert_subscription(101, uid, alias=name, title="原题")
               for uid, name in [(22, "甲"), (33, "乙"), (44, "丙")]]
    store.update_thread_view(101, {"label": "讨论/区"})
    for i in range(12):
        sub = (a, b, c)[i % 3]
        store.record_post(sub.id, Floor(100 + i, i, sub.author_uid, "", 10 + i // 2, str(i)))
    root = "/api/subscriptions/export"
    options = client.get(root + "/options").json()
    assert [item["total"] for item in options] == [4, 4, 4]
    body = {"format": "json", "subscription_ids": [b.id, a.id, b.id], "group_by": "thread"}
    response = client.post(root, json=body)
    assert _download_name(response).startswith("NGA提醒助手_讨论_区_")
    data = response.json()
    assert data["thread"] == {"tid": 101, "label": "讨论/区", "title": "原题"}
    assert [s["author_uid"] for s in data["subscriptions"]] == [33, 22]
    assert [r["pid"] for r in data["replies"]] == [100, 101, 103, 104, 106, 107, 109, 110]
    assert data["replies"][0]["name"] == "甲"
    assert data["replies"][1]["author_uid"] == 33
    sample = client.post(root + "/preview", json=body).json()
    assert sample[0]["data"]["replies"] == data["replies"][:5]

    body["format"] = "xlsx"
    sample = client.post(root + "/preview", json=body).json()
    assert sample[0]["data"][0] == ["甲", "1970-01-01 00:00:10", "0"]
    with ZipFile(BytesIO(client.post(root, json=body).content)) as workbook:
        sheet = ElementTree.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
        rows = sheet.findall(".//{*}row")
        assert len(rows) == 9
        assert all(len(row.findall("{*}c")) == 3 for row in rows)
        assert [row.findtext(".//{*}t") for row in rows[1:]] == ["甲", "乙"] * 4


def test_thread_archive_collisions_and_empty_files(client):
    store = client.app.state.nga.store
    ids = [store.upsert_subscription(t, 1, title="同名" if t < 3 else "").id for t in (1, 2, 3)]
    body = {"format": "json", "subscription_ids": ids, "group_by": "thread"}
    root = "/api/subscriptions/export"
    response = client.post(root, json=body)
    assert _download_name(response).endswith(".zip")
    with ZipFile(BytesIO(response.content)) as z:
        assert [name.split("_")[1] for name in z.namelist()] == ["同名", "同名（2）", "主题 3"]
        assert all(json.loads(z.read(name))["replies"] == [] for name in z.namelist())
    store.delete_subscription(ids[0])
    for path in (root, root + "/preview"):
        assert client.post(path, json=body).status_code == 404
        assert client.post(path, json={**body, "group_by": "invalid"}).status_code == 422


def test_export_rejects_missing_subscriptions_and_invalid_requests(client):
    store = client.app.state.nga.store
    sub = store.upsert_subscription(101, 22)
    for ids, file_format, status in (
        ([sub.id, sub.id + 1], "json", 404),
        ([], "json", 422),
        ([sub.id], "csv", 422),
    ):
        res = client.post("/api/subscriptions/export", json={
            "subscription_ids": ids, "format": file_format,
        })
        assert res.status_code == status


def test_add_subscription_requires_a_target_user(client):
    res = client.post("/api/subscriptions", json={"url": "https://bbs.nga.cn/read.php?tid=123"})
    assert res.status_code == 400
    assert "UID" in res.json()["detail"]


def test_add_subscription_rejects_a_bad_url(client):
    res = client.post("/api/subscriptions", json={"url": "not a url", "author_uid": 1})
    assert res.status_code == 400


def test_subscription_lifecycle(client, monkeypatch):
    _fake_thread(monkeypatch, [])

    res = client.post(
        "/api/subscriptions",
        json={"url": "https://bbs.nga.cn/read.php?tid=46046493&authorid=61765516"},
    )
    assert res.status_code == 200
    body = res.json()
    sub_id = body["id"]
    assert body["tid"] == 46046493
    assert body["author_uid"] == 61765516
    assert body["title"] == "某主题"

    listing = client.get("/api/subscriptions").json()
    assert len(listing) == 1
    assert listing[0]["unread"] == 0

    patched = client.patch(f"/api/subscriptions/{sub_id}", json={"enabled": False})
    assert patched.json()["enabled"] is False

    posts = client.get(f"/api/subscriptions/{sub_id}/posts").json()
    assert posts == []

    assert client.delete(f"/api/subscriptions/{sub_id}").status_code == 200
    assert client.get("/api/subscriptions").json() == []


def test_missing_subscription_returns_404(client):
    assert client.delete("/api/subscriptions/999").status_code == 404
    assert client.get("/api/subscriptions/999/posts").status_code == 404
    assert client.patch("/api/subscriptions/999", json={"enabled": True}).status_code == 404


def test_cookie_can_be_saved_and_cleared(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(
        NgaClient, "get_user_profile", lambda self, uid: {"uid": uid, "username": "someone"}
    )

    verified = client.post(
        "/api/setup/cookie/verify", json={"uid": "424242", "cid": "abc"}
    )
    assert verified.status_code == 200
    assert verified.json()["username"] == "someone"

    saved = client.post("/api/setup/cookie", json={"uid": "424242", "cid": "abc"})
    assert saved.status_code == 200

    status = client.get("/api/status").json()
    assert status["credentials_configured"] is True
    assert status["credentials_source"] == "store"

    assert client.delete("/api/setup/cookie").status_code == 200
    assert client.get("/api/status").json()["credentials_configured"] is False


def test_cookie_accepts_a_pasted_cookie_string(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_user_profile", lambda self, uid: {"uid": uid})
    res = client.post(
        "/api/setup/cookie/verify",
        json={"cookie": "ngaPassportUid=424242; ngaPassportCid=deadbeef"},
    )
    assert res.status_code == 200
    assert res.json()["uid"] == "424242"


def test_cookie_verification_rejects_incomplete_input(client):
    res = client.post("/api/setup/cookie/verify", json={"uid": "424242"})
    assert res.status_code == 400


def test_check_endpoints_exist(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))

    created = client.post(
        "/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516}
    )
    assert created.status_code == 200
    sub_id = created.json()["id"]

    # No credentials are configured, so checking a single subscription reports
    # the auth problem (401) instead of pretending it succeeded.
    one = client.post(f"/api/subscriptions/{sub_id}/check")
    assert one.status_code == 401

    # The "check everything" endpoint answers with a report either way.
    all_of_them = client.post("/api/check")
    assert all_of_them.status_code == 200
    assert "checked" in all_of_them.json()
    assert all_of_them.json()["errors"]


def test_check_on_a_missing_subscription_returns_404(client):
    assert client.post("/api/subscriptions/999/check").status_code == 404


def test_cookie_status_endpoint_reports_without_leaking(client):
    res = client.get("/api/setup/cookie")
    assert res.status_code == 200
    body = res.json()
    assert body["configured"] is False
    assert "cid" not in body


def test_cookie_status_after_saving(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_user_profile", lambda self, uid: {"uid": uid})
    client.post("/api/setup/cookie", json={"uid": "424242", "cid": "secret-value"})

    body = client.get("/api/setup/cookie").json()
    assert body["configured"] is True
    assert body["source"] == "store"
    assert "secret-value" not in str(body)


def test_notify_test_endpoint_reports_the_backend(client):
    res = client.post("/api/notify/test")
    assert res.status_code == 200
    body = res.json()
    assert "backend" in body
    assert isinstance(body["delivered"], bool)


def test_subscription_accepts_alias_and_color(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))

    created = client.post(
        "/api/subscriptions",
        json={
            "url": "https://bbs.nga.cn/read.php?tid=46046493&authorid=61765516",
            "alias": "我的关注",
            "color": "#A8442F",
        },
    )
    assert created.status_code == 200
    body = created.json()
    assert body["alias"] == "我的关注"
    assert body["color"] == "#A8442F"
    assert body["display_name"] == "我的关注"
    assert body["author_uid"] == 61765516
    assert body["tid"] == 46046493


def test_subscription_can_be_renamed_and_recoloured(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))
    created = client.post(
        "/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516}
    ).json()

    patched = client.patch(
        f"/api/subscriptions/{created['id']}",
        json={"alias": "新的名字", "color": "#3B6EA5"},
    ).json()

    assert patched["alias"] == "新的名字"
    assert patched["color"] == "#3B6EA5"


def test_a_subscription_alias_and_colour_can_be_cleared(client, monkeypatch):
    """空字符串是「清掉」，不是「没填」——这两条走的分支不一样。

    ``title`` 和 ``author_name`` 空了不写（空名字没意义），但 ``alias``
    和 ``color`` 空了就是要清掉：用户把自定义名字删掉，得真的删掉。
    """
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))
    created = client.post(
        "/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516}
    ).json()
    client.patch(
        f"/api/subscriptions/{created['id']}",
        json={"alias": "临时名字", "color": "#3B6EA5"},
    )

    cleared = client.patch(
        f"/api/subscriptions/{created['id']}", json={"alias": "", "color": ""}
    ).json()
    assert cleared["alias"] == ""
    assert cleared["color"] == ""


def test_subscription_accepts_a_bare_query_string(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))
    res = client.post(
        "/api/subscriptions", json={"url": "tid=46046493&authorid=61765516"}
    )
    assert res.status_code == 200
    assert res.json()["tid"] == 46046493
    assert res.json()["author_uid"] == 61765516


def test_post_listing_returns_plain_text_not_bbcode(client, monkeypatch):
    """楼层列表要给界面可读正文，不能把原始 BBCode 丢给前端。"""
    from nga_reminder.db import Store
    from nga_reminder.models import Floor
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "get_thread_title", lambda self, tid: ("某主题", "分区"))
    created = client.post(
        "/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516}
    ).json()

    raw = (
        "[quote][pid=888075883,47288722,5694]Reply[/pid] "
        "<b>Post by [uid=1305675]苍地哥[/uid] (2026-11-16 15:09)</b><br/>"
        "近期唯一解是老黄复出吗[/quote]我觉得是我们谁去应聘一下英伟达CEO吧"
    )
    store = Store(Settings().db_path)
    store.record_post(
        created["id"],
        Floor(
            pid=888076845,
            lou=1,
            author_uid=61765516,
            author_name="某人",
            timestamp=int(time.time()),
            content=raw,
        ),
        quote_text="苍地哥：近期唯一解是老黄复出吗",
    )

    posts = client.get(f"/api/subscriptions/{created['id']}/posts").json()
    assert len(posts) == 1
    body = posts[0]["content"]
    assert "[quote]" not in body
    assert "[/quote]" not in body
    assert "<b>" not in body
    assert "苍地哥" not in body  # 引用块被摘掉，单独放在 quote_text
    assert "我觉得是我们谁去应聘一下英伟达CEO吧" in body
    assert posts[0]["quote_text"] == "苍地哥：近期唯一解是老黄复出吗"


def test_frontend_is_never_served_stale(client):
    """本机自用工具改了前端必须立刻生效，所以禁止缓存。"""
    for path in ("/", "/static/app.js", "/static/style.css"):
        res = client.get(path)
        assert res.status_code == 200
        assert "no-cache" in res.headers.get("cache-control", "")


# ------------------------------------------------- 新加订阅：立刻取数


def _fake_thread(monkeypatch, floors):
    """把 NGA 的取数换成一组固定的楼层。"""
    from nga_reminder.models import ThreadPage
    from nga_reminder.nga.client import NgaClient

    monkeypatch.setattr(NgaClient, "has_credentials", property(lambda self: True))
    monkeypatch.setattr(NgaClient, "get_user_profile", lambda self, uid: {"uid": uid})

    def fake_page(self, tid, page=1, author_id=0):
        return ThreadPage(
            tid=tid,
            page=page,
            total_page=1,
            per_page=20,
            floor_count=len(floors),
            title="某主题",
            forum_name="分区",
            author_uid=1,
            author_name="楼主",
            floors=floors,
        )

    monkeypatch.setattr(NgaClient, "get_thread_page", fake_page)


def test_adding_a_subscription_pulls_the_data_right_away(client, monkeypatch):
    """新加订阅后立刻按订阅时间取一次数，取到的回复直接进通知流。"""
    from nga_reminder.models import Floor

    _fake_thread(
        monkeypatch,
        [
            Floor(
                pid=777,
                lou=0,
                author_uid=61765516,
                author_name="某人",
                timestamp=1_700_000_000,
                content="窗口里的回复",
            )
        ],
    )
    client.app.state.nga.watcher.notifier = QuietNotifier()
    # 订阅时间放到很久以前：这条回复落在窗口里
    client.post("/api/settings/view-since", json={"view_since": "2000-01-01T00:00:00+00:00"})

    res = client.post("/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516})

    assert res.status_code == 200
    body = res.json()
    assert body["fetch"]["new_posts"] == 1
    assert body["fetch"]["skipped"] is False
    assert body["title"] == "某主题"

    # 这条回复进了通知流
    feed = client.get("/api/notifications").json()
    assert [item["pid"] for item in feed] == [777]


def test_adding_a_subscription_without_credentials_skips_the_fetch(client, monkeypatch):
    """没 Cookie 就不抓：订阅照样加得进去，界面会说清楚为什么没取数。"""
    from nga_reminder.nga.client import NgaClient

    def unexpected_title(self, tid):
        pytest.fail("没有凭据时不该单独请求标题")

    monkeypatch.setattr(NgaClient, "get_thread_title", unexpected_title)
    monkeypatch.setattr(
        NgaClient,
        "get_thread_page",
        lambda self, tid, page=1, author_id=0: pytest.fail("没有凭据时不该发请求"),
    )

    res = client.post("/api/subscriptions", json={"tid": 46046493, "author_uid": 61765516})

    assert res.status_code == 200
    body = res.json()
    assert body["fetch"]["skipped"] is True
    assert body["fetch"]["new_posts"] == 0
    assert "Cookie" in body["fetch"]["reason"]


def test_duplicate_subscription_updates_metadata_without_refetching(client, monkeypatch):
    from nga_reminder.nga.client import NgaClient

    _fake_thread(monkeypatch, [])
    payload = {"tid": 101, "author_uid": 42}
    first = client.post("/api/subscriptions", json=payload).json()
    assert first["initialized"] is True

    def unexpected_page(*args, **kwargs):
        pytest.fail("更新已初始化的订阅时不该再次取数")

    monkeypatch.setattr(NgaClient, "get_thread_page", unexpected_page)
    again = client.post("/api/subscriptions", json={**payload, "alias": "新别名"}).json()
    assert again["id"] == first["id"]
    assert again["alias"] == "新别名"
    assert again["fetch"]["skipped"] is True

    client.patch(f"/api/subscriptions/{first['id']}", json={"enabled": False})
    checked = client.post(f"/api/subscriptions/{first['id']}/check").json()
    assert checked["skipped"] is True


def test_quick_add_only_creates_new_pairs(client):
    store = client.app.state.nga.store
    original = store.upsert_subscription(101, 22, alias="松风", color="#178d83")
    body = {"tid": 101, "author_uid": 22, "color": "#8570c9", "create_only": True}
    assert client.post("/api/subscriptions", json=body).status_code == 409
    saved = store.get_subscription(original.id)
    assert (saved.alias, saved.color) == ("松风", "#178d83")

    for pair in ({"tid": 102}, {"author_uid": 23}):
        result = client.post("/api/subscriptions", json=body | pair)
        assert result.is_success
        assert result.json()["color"] == body["color"]
    assert len(store.list_subscriptions()) == 3

    # The original subscription form still allows updating a known pair.
    result = client.post("/api/subscriptions", json=body | {"create_only": False})
    assert result.json()["id"] == original.id
    assert result.json()["color"] == body["color"]


def test_thread_search_and_quote_navigation(client):
    store = client.app.state.nga.store
    a = store.upsert_subscription(100, 10)
    b = store.upsert_subscription(100, 20)
    other = store.upsert_subscription(101, 20)
    stamp = 1_700_000_000

    def save(sub, pid, text, ref=None):
        raw = f"[quote][pid={ref}]Reply[/pid]hidden[/quote]" if ref else ""
        floor = Floor(pid, pid, sub.author_uid, "", stamp + pid // 10, raw + text)
        store.record_post(
            sub.id, floor, notified=True, floor_no=pid, quote_text="摘要" if ref else "",
        )

    save(a, 10, "abc 手柄")
    save(b, 20, "ABC 手柄", 10)
    save(b, 21, "abc 手柄", 30)
    save(b, 22, "100%_完成", 999)
    save(other, 30, "abc 手柄")
    store.set_view_since("2000-01-01T00:00:00+00:00")

    def search(**params):
        response = client.post("/api/threads/100/search", json=params)
        assert response.status_code == 200
        return response.json()

    first = search(query="AbC", limit=1)
    assert first["total"] == 3 and first["items"][0]["pid"] == 21
    page = search(query="AbC", cursor=first["next"])
    assert [r["pid"] for r in page["items"]] == [20, 10]
    assert page["next"] is None
    assert search(query="hidden")["total"] == 0
    assert search(query="%_")["total"] == 1
    assert search(query="#20")["items"][0]["pid"] == 20
    assert search(query="摘要", members=[a.id])["total"] == 0
    assert search(query="摘要", members=[a.id, b.id])["total"] == 3
    assert search(start=stamp + 1, end=stamp + 2)["total"] == 1
    assert search(members=[other.id])["total"] == 0
    page = search(ascending=True, limit=2)
    assert [r["pid"] for r in page["items"]] == [10, 20]
    assert search(ascending=True, cursor=page["next"])["items"][0]["pid"] == 21

    def feed(**params):
        rows = client.get("/api/notifications", params={"tid": 100, **params}).json()
        return {row["pid"]: row for row in rows}

    rows = feed()
    assert all(not row["read_at"] for row in rows.values())
    assert rows[20]["quote_pid"] == 10
    assert "quote_pid" not in rows[21] and "quote_pid" not in rows[22]
    assert feed(around=20)[20]["quote_pid"] == 10
    assert set(feed(around=20, subscription_id=b.id)) == {20, 21, 22}
    assert not feed(around=10, subscription_id=b.id)
    store.set_view_since(datetime.fromtimestamp(stamp + 2, UTC).isoformat())
    assert "quote_pid" not in feed()[20]
    assert search(query="#10")["total"] == 0
    store.set_view_since("2000-01-01T00:00:00+00:00")
    store.delete_subscription(a.id)
    assert "quote_pid" not in feed()[20]


def test_verify_additions_before_writing(client, monkeypatch):
    from nga_reminder.nga.errors import NgaApiError, NgaAuthError, NgaRequestError

    _fake_thread(monkeypatch, [])
    state = client.app.state.nga
    state.store.upsert_subscription(11, 20)
    source = state.store.upsert_subscription(12, 30)
    calls = []

    def profile(uid):
        calls.append(uid)
        if uid == 31:
            raise NgaApiError(-1, "用户不存在")
        return {} if uid == 30 else {"uid": str(uid)}

    monkeypatch.setattr(state.client, "get_user_profile", profile)
    body = {"tid": 11, "author_uid": 30}
    response = client.post("/api/subscriptions", json=body)
    assert response.status_code == 400 and "UID 30" in response.json()["detail"]
    members = [{"uid": uid, "color": "#123abc"} for uid in (20, 21, 21, 30, 31)]
    response = client.post("/api/threads/11/members", json={"members": members})
    assert response.status_code == 400 and "30、31" in response.json()["detail"]
    assert calls == [30, 21, 30, 31]
    assert state.store.thread_uids(11) == {20}
    copy = {"target": 13, "colors": {str(source.id): "#123abc"}, "existing": []}
    assert client.post("/api/threads/12/copy", json=copy).status_code == 400

    for error, status in [(NgaApiError(14), 400), (NgaAuthError(), 401), (NgaRequestError(), 502)]:
        def fail(*args, exc=error, **kwargs):
            raise exc

        monkeypatch.setattr(state.client, "get_thread_page", fail)
        response = client.post("/api/threads/12/copy", json=copy)
        assert response.status_code == status
        assert ("主题 ID" in response.json()["detail"]) == (status == 400)
        assert not state.store.thread_uids(13)
        assert client.post("/api/subscriptions", json=body).status_code == status
    assert state.store.thread_uids(11) == {20}


def test_verified_user_without_replies_reuses_first_page(client, monkeypatch):
    _fake_thread(monkeypatch, [])
    nga = client.app.state.nga.client
    fetch = nga.get_thread_page
    pages = []

    def record(tid, page=1, author_id=0):
        pages.append((tid, page, author_id))
        return fetch(tid, page, author_id)

    monkeypatch.setattr(nga, "get_thread_page", record)
    response = client.post("/api/subscriptions", json={"tid": 11, "author_uid": 33})
    assert response.is_success and response.json()["initialized"]
    assert pages.count((11, 1, 0)) == 1


def test_copy_thread_merges_without_overwriting(client):
    store = client.app.state.nga.store
    a = store.upsert_subscription(100, 10, alias="甲", color="#abcdef")
    b = store.upsert_subscription(100, 11, alias="乙", author_name="名字")
    store.set_enabled(b.id, False)
    store.record_post(b.id, Floor(1, 1, 11, "", 10, "原帖"), notified=True, floor_no=1)
    path = "/api/threads/100/copy"
    data = {"target": 100, "colors": {str(a.id): "#abcdef", str(b.id): "#112233"},
            "existing": []}
    assert client.post(path, json=data).status_code == 400
    data["target"] = 200
    assert client.post(path, json=data).json() == {"added": 2, "skipped": 0}
    assert client.get("/api/threads/200/delete-preview").json() == {"replies": 0}
    assert client.post(path, json=data).status_code == 409
    other = store.upsert_subscription(300, 10, alias="保留")
    store.set_enabled(other.id, False)
    data.update(target=300, existing=[other.id])
    assert client.post(path, json=data).json() == {"added": 1, "skipped": 1}
    target = next(s for s in store.list_subscriptions() if s.tid == 300 and s.author_uid == 11)
    assert target.enabled and target.alias == "乙" and target.color == "#112233"
    assert target.author_name == "名字" and not store.get_subscription(b.id).enabled
    assert not store.get_subscription(other.id).enabled
    assert store.get_subscription(other.id).alias == "保留"
    data["existing"].append(target.id)
    assert client.post(path, json=data).json() == {"added": 0, "skipped": 2}


@pytest.mark.parametrize("mode", ["new", "existing_member", "existing_owner", "no_owner"])
def test_copy_thread_owner(client, mode):
    store = client.app.state.nga.store
    owner = store.upsert_subscription(101, 10)
    member = store.upsert_subscription(101, 20)
    if mode != "no_owner":
        store.update_thread_view(101, {"owner_id": owner.id})
    existing = []
    if mode.startswith("existing"):
        other = store.upsert_subscription(202, 10 if mode == "existing_member" else 30)
        existing.append(other.id)
        store.update_thread_view(202, {
            "label": "目标", "artwork": 3, "pinned": True,
            "owner_id": other.id if mode == "existing_owner" else None,
        })
    data = {"target": 202, "colors": {str(s.id): "#123456" for s in (owner, member)},
            "existing": existing}
    assert client.post("/api/threads/101/copy", json=data).is_success
    dest = next(s for s in store.list_subscriptions() if s.tid == 202 and s.author_uid == 10)
    details = store.thread_details()[dest.id]
    expected = None if mode == "no_owner" else (other.id if mode == "existing_owner" else dest.id)
    assert details["owner_id"] == expected
    if existing:
        assert (details["label"], details["artwork"], details["pinned"]) == ("目标", 3, 1)


def test_delete_thread_requires_exact_confirmation_and_snapshot(client):
    store = client.app.state.nga.store
    a, b, other = [store.upsert_subscription(t, u) for t, u in [(1, 4), (1, 5), (2, 4)]]
    for sub in (a, b, other):
        store.record_post(sub.id, Floor(1, 1, sub.author_uid, "", 10, "回复"),
                          notified=True, floor_no=1)
        store.log_notification(sub.id, 1, "标题", "回复")
        store.update_thread_view(sub.tid, {"owner_id": sub.id})
    path = "/api/threads/1/delete"
    assert client.get(path + "-preview").json() == {"replies": 2}
    data = {"confirmation": "删除1 ", "ids": [a.id, b.id], "replies": 2}
    assert client.post(path, json=data).status_code == 400
    data["confirmation"] = "删除1"
    for patch in ({"ids": [a.id]}, {"replies": 1}):
        assert client.post(path, json=data | patch).status_code == 409
    assert client.post(path, json=data).json() == {"deleted": 2}
    assert client.post(path, json=data).status_code == 409
    assert [s.id for s in store.list_subscriptions()] == [other.id]
    assert store.thread_reply_count(1) == 0 and store.thread_reply_count(2) == 1
    assert len(store.list_notifications()) == 1
    assert set(store.thread_details()) == {other.id}
    assert store.thread_details()[other.id]["owner_id"] == other.id
    assert store._connect().execute("SELECT tid FROM thread_view").fetchone()[0] == 2


def test_batch_add_only_creates_new_members(client):
    store = client.app.state.nga.store
    sub = store.upsert_subscription(100, 10, alias="保留", color="#aaaaaa")
    members = [{"uid": uid, "color": "#123abc"} for uid in [10, 20, 20, 30]]
    path = "/api/threads/100/members"
    result = client.post(path, json={"members": members}).json()
    assert result == {"added": 2, "skipped": 2, "pending": 2}
    assert client.post(path, json={"members": members}).json()["added"] == 0
    assert store.get_subscription(sub.id).color == "#aaaaaa"
    assert store.get_subscription(sub.id).alias == "保留"
    assert len(store.list_subscriptions()) == 3
    assert client.post(path, json={"members": members * 13}).status_code == 422


def test_subscription_inbox_filters_and_read_actions(client):
    store = client.app.state.nga.store
    a = store.upsert_subscription(11, 22)
    b = store.upsert_subscription(12, 22)

    def save(sub, pid, ts):
        store.record_post(
            sub.id, Floor(pid, pid, 22, "", ts, "手柄" if pid != 4 else "键盘"),
            notified=True, floor_no=pid, quote_text="蓝牙" if pid == 4 else "",
        )

    save(a, 1, 90)
    save(a, 3, 120)
    save(b, 4, 120)
    save(b, 2, 100)
    store.set_view_since(datetime.fromtimestamp(100, UTC).isoformat())

    def feed(**params):
        r = client.get("/api/notifications", params={"by_post": True, **params})
        assert r.status_code == 200
        return r.json()

    assert [n["pid"] for n in feed()] == [4, 3, 2]
    cursor = feed(limit=1)[0]["cursor"]
    assert [n["pid"] for n in feed(before=cursor, query="手柄")] == [3, 2]
    assert [n["pid"] for n in feed(query="手柄", subscription_id=a.id)] == [3]
    assert feed(query="蓝牙")[0]["pid"] == 4
    assert feed(query="#3")[0]["pid"] == 3
    assert feed(query="#1") == []
    client.post("/api/threads/11/read", json={"pids": [3]})
    url = "/api/notifications/read-all"
    marked = client.post(url).json()
    assert marked["marked"] == 2 and not feed(unread=True)
    assert client.post(url, params={"undo": "bad"}).status_code == 400
    assert client.post(url, params={"undo": marked["stamp"]}).json()["marked"] == 2
    assert [n["pid"] for n in feed(unread=True)] == [4, 2]
    assert client.post(f"/api/subscriptions/{b.id}/unread/3").json()["marked"] == 0
    assert client.post(f"/api/subscriptions/{a.id}/unread/3").json()["marked"] == 1
    assert len(feed(unread=True)) == 3
