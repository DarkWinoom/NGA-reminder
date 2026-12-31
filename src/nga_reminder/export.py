"""Serialize subscription data for download."""

from __future__ import annotations

import heapq
import json
import re
from collections.abc import Iterable
from datetime import UTC, datetime, tzinfo
from io import BytesIO
from itertools import islice
from typing import Literal
from unicodedata import normalize
from zipfile import ZIP_DEFLATED, ZipFile

from xlsxwriter import Workbook

from .models import Subscription
from .nga.bbcode import extract_quotes, to_display_text
from .nga.client import post_url

MEDIA_TYPES = {
    "json": "application/json",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

SUBSCRIPTION_FIELDS = (
    "id",
    "tid",
    "author_uid",
    "title",
    "author_name",
    "alias",
    "color",
    "enabled",
    "created_at",
    "last_checked_at",
)

EXPORT_NAME = "NGA提醒助手"
REPLY_HEADERS = ("订阅名称", "回复时间", "回复内容")
XLSX_ROW_LIMIT = 1_048_576


Selection = list[tuple[Subscription, list[dict]]]
PREVIEW_ROWS = 5


def thread_names(options: list[dict]) -> dict[int, dict]:
    threads = {}
    for opt in options:
        tid = opt["tid"]
        info = threads.setdefault(tid, {"tid": tid, "title": "", "label": opt["label"] or ""})
        if not info["title"]:
            info["title"] = opt["title"]
    return threads


def _files(selection: Selection, threads: dict[int, dict] | None, fmt: str, stamp: str):
    groups: dict[int, Selection] = {}
    for sub, records in selection:
        key = sub.tid if threads is not None else sub.id
        groups.setdefault(key, []).append((sub, records))

    used = set()
    for group in groups.values():
        sub = group[0][0]
        thread = threads.get(sub.tid) if threads is not None else None
        if threads is not None and not thread:
            raise ValueError("主题不存在")
        label = (thread["label"] or thread["title"]) if thread else sub.display_name
        fallback = f"主题 {sub.tid}" if thread else f"UID {sub.author_uid}"
        name = normalize("NFC", label)
        safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")[:50] or fallback
        stem = f"{EXPORT_NAME}_{safe}"
        filename = f"{stem}_{stamp}.{fmt}"
        suffix = 2
        while filename.casefold() in used:
            filename = f"{stem}（{suffix}）_{stamp}.{fmt}"
            suffix += 1
        used.add(filename.casefold())
        yield filename, group, thread


def _rows(group: Selection, thread: dict | None):
    def pairs(sub, records):
        for record in records:
            yield sub, record

    if not thread:
        yield from pairs(*group[0])
        return
    yield from heapq.merge(
        *(pairs(sub, records) for sub, records in group),
        key=lambda pair: (pair[1]["ts"], pair[1]["pid"], pair[0].id),
    )


def _json_data(group: Selection, thread: dict | None, rows: Iterable) -> dict:
    subscriptions = []
    for sub, _ in group:
        metadata = sub.to_dict()
        subscriptions.append({key: metadata[key] for key in SUBSCRIPTION_FIELDS})
    replies = []
    for sub, record in rows:
        reply = _display_reply(sub.tid, record)
        if thread:
            reply.update(subscription_id=sub.id, author_uid=sub.author_uid, name=sub.display_name)
        replies.append(reply)
    if thread:
        return {"thread": thread, "subscriptions": subscriptions, "replies": replies}
    return {"subscription": subscriptions[0], "replies": replies}


def preview_export(selection: Selection, fmt: str, at: datetime, threads: dict | None) -> list:
    files = []
    for name, group, thread in _files(selection, threads, fmt, at.strftime("%Y%m%d%H%M%S")):
        rows = islice(_rows(group, thread), PREVIEW_ROWS)
        if fmt == "json":
            data = _json_data(group, thread, rows)
        else:
            data = [
                [
                    sub.display_name,
                    datetime.fromtimestamp(r["ts"], at.tzinfo).strftime("%Y-%m-%d %H:%M:%S")
                    if r["ts"] > 0
                    else "",
                    _excel_text(to_display_text(r["content"])),
                ]
                for sub, r in rows
            ]
        files.append({"filename": name, "data": data})
    return files


def build_export(
    selection: Selection,
    file_format: Literal["json", "xlsx"],
    exported_at: datetime,
    threads: dict[int, dict] | None = None,
) -> tuple[str, str, bytes]:
    stamp = exported_at.strftime("%Y%m%d%H%M%S")
    files = list(_files(selection, threads, file_format, stamp))

    def serialize(group, thread):
        rows = _rows(group, thread)
        if file_format == "xlsx":
            return _xlsx(rows, exported_at.tzinfo or UTC)
        return json.dumps(_json_data(group, thread, rows), ensure_ascii=False, indent=2).encode()

    if len(files) == 1:
        name, group, thread = files[0]
        return name, MEDIA_TYPES[file_format], serialize(group, thread)

    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        for name, group, thread in files:
            archive.writestr(name, serialize(group, thread))
    return f"{EXPORT_NAME}_{stamp}.zip", "application/zip", output.getvalue()


def _display_reply(tid: int, record: dict) -> dict:
    timestamp = record["ts"]
    content = record["content"]
    quote_text = record["quote_text"]
    if not quote_text:
        quote_text = "\n".join(to_display_text(quote.text) for quote in extract_quotes(content))
    return {
        "pid": record["pid"],
        "posted_at": datetime.fromtimestamp(timestamp, UTC).isoformat() if timestamp > 0 else None,
        "floor_no": max(record["floor_no"], 0) or None,
        "page": record["floor_page"] or None,
        "content": to_display_text(content),
        "quote_text": quote_text,
        "url": post_url(tid, record["pid"], record["floor_page"]),
    }


def _xlsx(rows: Iterable[tuple[Subscription, dict]], zone: tzinfo) -> bytes:
    output = BytesIO()
    with Workbook(output, {"constant_memory": True}) as workbook:
        header = workbook.add_format({"bold": True, "bg_color": "#313857", "font_color": "#FFFFFF"})
        wrap = workbook.add_format({"text_wrap": True, "valign": "top"})
        reply_time = workbook.add_format({"num_format": "yyyy-mm-dd hh:mm:ss"})
        sheet_no = 1
        sheet = _reply_sheet(workbook, "回复记录", header, wrap)
        row = 1
        for sub, reply in rows:
            if row == XLSX_ROW_LIMIT:
                sheet.autofilter(0, 0, row - 1, 2)
                sheet_no += 1
                sheet = _reply_sheet(workbook, f"回复记录 {sheet_no}", header, wrap)
                row = 1
            sheet.write_string(row, 0, _excel_text(sub.display_name))
            if reply["ts"] > 0:
                posted_at = datetime.fromtimestamp(reply["ts"], zone).replace(tzinfo=None)
                sheet.write_datetime(row, 1, posted_at, reply_time)
            sheet.write_string(row, 2, _excel_text(to_display_text(reply["content"])))
            row += 1
        if row > 1:
            sheet.autofilter(0, 0, row - 1, 2)
    return output.getvalue()


def _reply_sheet(workbook, name, header, wrap):
    sheet = workbook.add_worksheet(name)
    sheet.set_column(0, 1, 24)
    sheet.set_column(2, 2, 76, wrap)
    sheet.freeze_panes(1, 0)
    sheet.write_row(0, 0, REPLY_HEADERS, header)
    return sheet


def _excel_text(text: str) -> str:
    encoded = text.encode("utf-16-le")
    if len(encoded) <= 2 * 32_767:
        return text
    return encoded[: 2 * 32_766].decode("utf-16-le", errors="ignore") + "…"
