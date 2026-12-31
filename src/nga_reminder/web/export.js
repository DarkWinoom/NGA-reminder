"use strict";

function initExport() {
  const dialog = $("modal-export"),
    field = (id) => $("ex-" + id),
    list = field("list");
  const icons = {
    chat: "M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-2 0-2-2V6q0-2 3-2 M7 11h.2m4.6 0h.2m4.6 0h.2",
    person: "M16 8a4 4 0 1 0-8 0 4 4 0 1 0 8 0M4 21a8 8 0 1 1 16 0",
    download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 002 2h12a2 2 0 002-2v-4",
    close: "M6 6l12 12M6 18 18 6",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    xlsx: "M4 4h16v16H4zM4 9h16M4 14h16M10 9v11",
    json: "M9 4H7Q5 4 5 6v4q0 2-2 2 2 0 2 2v4q0 2 2 2h2m6-16h2q2 0 2 2v4q0 2 2 2-2 0-2 2v4q0 2-2 2h-2",
    zip: "M3 7h18v14H3zM2 3h20v4H2zM12 7v8m-2 0h4v3h-4z",
    info: "M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 11v5M12 7v.5",
    tick: "m5 12 5 5 9-10",
    part: "M5 12h14",
    chev: "m6 9 6 6 6-6",
    up: "m6 15 6-6 6 6",
  };

  for (const node of dialog.querySelectorAll("[data-i]")) node.append(icon(icons[node.dataset.i]));
  const endpoint = "/api/subscriptions/export";
  const storageKey = "nga-export-format";
  let subs = [],
    groups = [],
    selected = new Set(),
    expanded = new Set(),
    byThread,
    format = "xlsx";
  let session = 0,
    busy = false,
    loading = false;
  try {
    if (localStorage.getItem(storageKey) === "json") format = "json";
  } catch {}

  function error(message = "") {
    field("error").textContent = message;
    field("error").hidden = !message;
  }
  function button(cls, name, action) {
    const b = el("button", cls);
    b.type = "button";
    b.setAttribute("aria-label", name);
    b.onclick = action;
    return b;
  }
  function groupOptions(options) {
    const grouped = new Map();
    for (const s of options) {
      s.name = s.alias || s.author_name || "UID " + s.author_uid;
      if (!grouped.has(s.tid))
        grouped.set(s.tid, {
          tid: s.tid,
          title: "",
          items: [],
          art: s.artwork ?? s.tid % 5,
          label: s.label,
        });
      const g = grouped.get(s.tid);
      g.title ||= s.title;
      g.items.push(s);
      s.group = g;
    }
    for (const g of grouped.values()) g.name = g.label || g.title || "主题 " + g.tid;
    return [...grouped.values()];
  }
  const chosen = (items) => items.filter((s) => selected.has(s.id));
  const count = (items) => items.reduce((sum, s) => sum + s.total, 0);
  const full = (items) => items.length > 0 && items.every((s) => selected.has(s.id));
  const query = () => field("q").value.trim().toLowerCase();
  function matches(s) {
    const term = query();
    return [s.name, s.author_name, s.author_uid, s.tid, s.title, s.group.title, s.group.name].some(
      (value) =>
        String(value || "")
          .toLowerCase()
          .includes(term),
    );
  }
  function toggle(items) {
    const add = !full(items);
    for (const s of items) add ? selected.add(s.id) : selected.delete(s.id);
    render();
  }
  function row(g, items, sub = null, child = false) {
    const name = sub ? sub.name : g.name,
      marked = chosen(items),
      checked = full(items),
      partial = marked.length > 0 && !checked;
    const line = el("div", "row");
    const select = () => toggle(items);
    const check = button("check", name, select);
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", partial ? "mixed" : String(checked));
    if (checked || partial) {
      check.classList.add(checked ? "sel" : "part");
      check.append(icon(checked ? icons.tick : icons.part));
    }
    const label = button("label", name, select);
    if (sub) {
      const face = el("span", "avatar", Array.from(name)[0]);
      face.style.backgroundColor = conversations.displayedColor(sub);
      label.append(face);
    } else {
      label.innerHTML = conversations.art(g.art);
    }
    const info = el("span", "info");
    const title = el("b", "", name);
    title.title = name;
    const meta = sub
      ? (child ? "" : g.name + " · ") + "UID " + sub.author_uid
      : (partial ? "已选 " + marked.length + " / " : "") +
        items.length +
        " 位用户 · " +
        count(partial ? marked : items) +
        " 条回复";
    info.append(title, el("small", "", meta));
    label.append(info);
    line.append(check, label);
    if (sub) line.append(el("small", "", sub.total + " 条"));
    else {
      const open = expanded.has(g.tid);
      const more = button("more", (open ? "收起" : "展开") + name, () => {
        open ? expanded.delete(g.tid) : expanded.add(g.tid);
        render();
      });
      more.setAttribute("aria-expanded", String(open));
      more.append(icon(open ? icons.up : icons.chev));
      line.append(more);
    }
    return line;
  }

  function render() {
    const visible = subs.filter(matches);
    field("clear").hidden = !field("q").value;
    field("all").disabled = loading || !visible.length;
    field("all").textContent = (full(visible) ? "取消全选" : "全选") + (query() ? "匹配项" : "");
    field("q").placeholder = byThread ? "搜索主题、TID、昵称或 UID" : "搜索昵称、UID 或主题";
    for (const [id, on] of [
      ["topic", byThread],
      ["sub", !byThread],
      ["xlsx", format === "xlsx"],
      ["json", format === "json"],
    ])
      field(id).setAttribute("aria-pressed", String(on));
    const fragment = document.createDocumentFragment();
    if (!visible.length)
      fragment.append(
        el(
          "div",
          "blank",
          loading ? "正在加载订阅…" : subs.length ? "没有匹配的结果" : "还没有可以导出的订阅",
        ),
      );
    else if (byThread) {
      for (const g of groups) {
        const items = g.items.filter(matches);
        if (!items.length) continue;
        const block = el("div", "group");
        block.append(row(g, items));
        if (expanded.has(g.tid)) {
          const child = el("div", "child");
          for (const s of items) child.append(row(g, [s], s, true));
          block.append(child);
        }
        fragment.append(block);
      }
    } else
      for (const s of visible) {
        const block = el("div", "group");
        block.append(row(s.group, [s], s));
        fragment.append(block);
      }
    const scroll = list.scrollTop;
    const focus = Array.from(list.querySelectorAll("button")).indexOf(document.activeElement);
    list.replaceChildren(fragment);
    list.scrollTop = scroll;
    list.querySelectorAll("button")[focus]?.focus({ preventScroll: true });
    summary();
  }

  function file(name, meta, kind) {
    const row = el("div", "file"),
      badge = el("span", "ico " + kind),
      info = el("div", "info");
    badge.append(icon(icons[kind]));
    info.append(el("b", "", name));
    if (meta) info.append(el("small", "", meta));
    row.title = name;
    row.append(badge, info);
    return row;
  }

  function summary() {
    const selection = chosen(subs);
    const files = byThread
      ? groups.map((g) => chosen(g.items)).filter((a) => a.length)
      : selection.map((s) => [s]);
    const zip = files.length > 1;
    const now = new Date();
    const stamp = [
      now.getFullYear(),
      now.getMonth() + 1,
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
    ]
      .map((n) => String(n).padStart(2, "0"))
      .join("");
    const box = field("files"),
      tree = el("div", "tree"),
      used = new Set();
    box.replaceChildren();
    if (!files.length) box.append(el("div", "blank", "勾选主题或订阅后预览文件"));
    if (zip)
      box.append(
        file(
          "NGA提醒助手_" + stamp + ".zip",
          files.length + " 份 " + format.toUpperCase() + " 文件",
          "zip",
        ),
        tree,
      );
    for (const items of files) {
      const s = items[0],
        name = byThread ? s.group.name : s.name;
      const base =
        Array.from(
          name
            .normalize("NFC")
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
            .replace(/^[ .]+|[ .]+$/g, ""),
        )
          .slice(0, 50)
          .join("") || (byThread ? "主题 " + s.tid : "UID " + s.author_uid);
      let safe = base,
        i = 2;
      while (used.has(safe.toLowerCase())) safe = base + "（" + i++ + "）";
      used.add(safe.toLowerCase());
      const meta = (byThread ? items.length + " 位用户 · " : "") + count(items) + " 条回复";
      (zip ? tree : box).append(
        file("NGA提醒助手_" + safe + "_" + stamp + "." + format, zip ? "" : meta, format),
      );
    }
    field("explain").textContent = byThread
      ? "每个主题一份文件，所选用户的全部本地回复按时间合并。"
      : "每条订阅单独生成一份文件，包含本地保存的全部回复。";
    field("total").replaceChildren(
      el(
        "strong",
        "",
        "已选 " + (byThread ? files.length + " 个主题 · " : "") + selection.length + " 条订阅",
      ),
      "　共 " + count(selection) + " 条回复",
    );
    field("view").hidden = !selection.length;
    field("download").disabled = busy || !selection.length;
    field("action").textContent = "下载 " + (zip ? "ZIP" : format.toUpperCase());
  }

  function showSample(files) {
    const samples = field("samples");
    samples.replaceChildren(
      el("div", "note", "每份文件预览前 5 条，下载时包含全部本地记录。文件名时间以下载时为准。"),
    );
    for (const { filename, data } of files) {
      samples.append(el("h2", "", filename));
      if (format === "json") {
        samples.append(el("pre", "", JSON.stringify(data, null, 2)));
        continue;
      }
      if (!data.length) {
        samples.append(el("p", "muted", "暂无回复，仅导出表头"));
        continue;
      }
      const table = el("table");
      for (const [i, values] of [["订阅名称", "回复时间", "回复内容"], ...data].entries()) {
        const row = el("tr");
        for (const value of values) row.append(el(i ? "td" : "th", "", value));
        table.append(row);
      }
      samples.append(table);
    }
    field("content").hidden = true;
    field("sample").hidden = false;
    field("sample").scrollTop = 0;
    field("cancel").textContent = "返回";
    field("back").focus({ preventScroll: true });
  }
  function back() {
    field("content").hidden = false;
    field("sample").hidden = true;
    field("cancel").textContent = "取消";
    error();
  }
  function download(blob, disposition) {
    const filename = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if (!filename) throw new Error("未收到有效文件名，请重试");
    const link = el("a");
    link.download = decodeURIComponent(filename);
    link.href = URL.createObjectURL(blob);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  async function submit(preview) {
    if (!selected.size || busy) return;
    const current = session;
    busy = true;
    error();
    const options = {
      subscription_ids: chosen(subs).map((s) => s.id),
      format,
      group_by: byThread ? "thread" : "subscription",
      timezone_offset_minutes: -new Date().getTimezoneOffset(),
    };
    field("content").inert = true;
    field("download").disabled = true;
    field("action").textContent = preview ? "正在预览…" : "正在导出…";
    try {
      if (preview) {
        const files = await post(endpoint + "/preview", options);
        if (current === session && dialog.open) showSample(files);
      } else {
        const res = await request(endpoint, { method: "POST", body: JSON.stringify(options) });
        const blob = await res.blob();
        if (current !== session || !dialog.open) return;
        download(blob, res.headers.get("Content-Disposition"));
        dialog.close();
        toast("导出文件已生成", "ok");
      }
    } catch (e) {
      if (current === session) error(e.message);
    } finally {
      if (current === session) {
        busy = false;
        field("content").inert = false;
        summary();
      }
    }
  }
  async function open() {
    const current = ++session;
    byThread = conversations.active;
    selected = new Set();
    expanded = new Set();
    groups = [];
    subs = [];
    busy = false;
    loading = true;
    field("content").inert = false;
    field("q").value = "";
    field("q").disabled = true;
    back();
    render();
    dialog.showModal();
    field("content").scrollTop = 0;
    try {
      const data = await api(endpoint + "/options");
      if (current !== session || !dialog.open) return;
      subs = data;
      groups = groupOptions(subs);
      const active = byThread
        ? subs.filter((s) => s.tid === conversations.threadId)
        : subs.filter((s) => s.id === state.activeSubId);
      selected = new Set((subs.length === 1 ? subs : active).map((s) => s.id));
    } catch (e) {
      if (current === session) error(e.message);
    } finally {
      if (current === session) {
        loading = false;
        field("q").disabled = false;
        render();
        list.scrollTop = 0;
        list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
      }
    }
  }
  function search() {
    if (byThread && query())
      for (const g of groups) {
        if (g.items.some(matches) && !g.items.every(matches)) expanded.add(g.tid);
      }
    render();
    list.scrollTop = 0;
  }
  field("topic").onclick = () => {
    byThread = true;
    search();
  };
  field("sub").onclick = () => {
    byThread = false;
    search();
  };
  for (const f of ["xlsx", "json"])
    field(f).onclick = () => {
      format = f;
      try {
        localStorage.setItem(storageKey, f);
      } catch {}
      render();
    };
  field("all").onclick = () => toggle(subs.filter(matches));
  field("q").oninput = search;
  field("clear").onclick = () => {
    field("q").value = "";
    search();
    field("q").focus();
  };
  field("view").onclick = () => submit(true);
  field("download").onclick = () => submit(false);
  field("back").onclick = () => {
    back();
    field("view").focus();
  };
  field("close").onclick = () => dialog.close();
  field("cancel").onclick = () => (field("sample").hidden || busy ? dialog.close() : back());
  dialog.oncancel = (e) => {
    if (!field("sample").hidden && !busy) {
      e.preventDefault();
      back();
    }
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    session++;
    field("samples").replaceChildren();
    receipts.schedule();
  };
  $("btn-export").onclick = open;
}
