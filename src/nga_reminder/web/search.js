function parseMemberId(token) {
  let raw = token;
  if (!/^\d+$/.test(raw)) {
    try {
      const url = new URL(token);
      if (
        !/^https?:$/.test(url.protocol) ||
        !/(^|\.)(nga\.cn|ngabbs\.com|nga\.178\.com)$/i.test(url.hostname) ||
        !/^\/(nuke|user|profile)\.php$/i.test(url.pathname)
      )
        return null;
      raw = url.searchParams.get("uid") || "";
    } catch {
      return null;
    }
  }
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(+raw) ? +raw : null;
}

// Render untrusted names and excerpts as text, including the highlighted parts.
function highlightText(node, text, term) {
  const lower = text.toLowerCase(),
    needle = term.toLowerCase();
  let start = 0,
    at;
  node.replaceChildren();
  while (needle && (at = lower.indexOf(needle, start)) !== -1) {
    node.append(text.slice(start, at), el("mark", "", text.slice(at, at + needle.length)));
    start = at + needle.length;
  }
  node.append(text.slice(start));
}

function createReplySearch(current, color, navigate, narrow) {
  const rail = $("rail"),
    input = $("query"),
    results = $("results"),
    pop = $("pop");
  const paths = {
    search: "M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
    x: "M6 6l12 12M6 18L18 6",
    disk: "M4 3h16v18H4zM4 15h16M8 18h1",
    crown: "M3 6l5 5 4-7 4 7 5-5-2 11H5ZM6 20h12",
    users: "M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 20a7 6 0 0 1 14 0M18 5q5 3 0 6m1 3q3 2 3 6",
    date: "M3 5h18v16H3zM3 10h18M8 3v4M16 3v4",
  };
  document.querySelectorAll("[data-icon]").forEach((n) => {
    if (paths[n.dataset.icon]) n.prepend(icon(paths[n.dataset.icon], "svg"));
  });
  const members = new Set();
  let dates = [],
    owner = false,
    ascending = false,
    timer,
    request,
    picker,
    thread,
    signature,
    savedScroll = 0;
  const day = (d) => d.getMonth() + 1 + "/" + d.getDate();
  function action(cls, label, run) {
    const b = el("button", cls, label);
    b.onclick = run;
    return b;
  }
  function face(s) {
    const a = el("span", "small-face", Array.from(s.display_name)[0]);
    a.style.backgroundColor = color(s);
    return a;
  }
  function hidePop() {
    picker?.destroy();
    picker = null;
    pop.hidden = true;
    pop.replaceChildren();
  }
  function show(visible) {
    hidePop();
    if (!rail.hidden) savedScroll = results.scrollTop;
    rail.hidden = !visible;
    document.body.classList.toggle("searching", visible);
    $("find").setAttribute("aria-expanded", visible);
    if (visible) {
      results.scrollTop = savedScroll;
      input.focus({ preventScroll: true });
    }
    receipts.schedule();
  }
  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }
  function reset() {
    stop();
    show(false);
    thread = null;
    members.clear();
    dates = [];
    owner = ascending = false;
    input.value = "";
    results.replaceChildren();
    savedScroll = 0;
  }
  function sync() {
    const g = current();
    if (!thread) return;
    if (thread !== g?.tid) return reset();
    const key = JSON.stringify([g.owner_id, g.members.map((s) => [s.id, s.display_name, s.color])]);
    if (signature === key) return;
    signature = key;
    if (!g.owner_id) owner = false;
    for (const id of members) if (!g.members.some((s) => s.id === id)) members.delete(id);
    hidePop();
    if (!rail.hidden) refresh();
    else {
      stop();
      results.replaceChildren();
    }
  }
  function open() {
    if (!current()) return;
    show(true);
    thread = current().tid;
    signature = null;
    sync();
  }
  function card(n, term) {
    const s = current().members.find((m) => m.id === n.subscription_id);
    if (!s) return;
    const item = action("result", "", () => {
      results.querySelector(".active")?.classList.remove("active");
      item.classList.add("active");
      hidePop();
      if (narrow.matches) show(false);
      navigate(n.pid);
    });
    const top = el("span", "card-top");
    const d = new Date(n.ts * 1000);
    const time = el("time", "", day(d) + " " + d.toTimeString().slice(0, 5));
    time.title = fullTime(d);
    top.append(face(s), el("b", "", s.display_name), time);
    if (n.floor_no > 0) top.append(el("small", "", "#" + n.floor_no));
    const snippet = el("p");
    const needle = /^#\d+$/.test(term) ? "" : term.toLowerCase();
    let text = n.content || n.quote_text;
    if (!text.toLowerCase().includes(needle)) text = "引用 · " + n.quote_text;
    const start = Math.max(0, text.toLowerCase().indexOf(needle) - 12);
    highlightText(
      snippet,
      (start ? "…" : "") + text.slice(start, start + 220).replace(/\s+/g, " "),
      needle,
    );
    item.append(top, snippet);
    results.append(item);
  }
  async function fetchPage(cursor = null) {
    const controller = new AbortController();
    request = controller;
    const query = input.value.trim();
    const end = dates.length ? new Date(dates.at(-1)) : null;
    if (end) end.setDate(end.getDate() + 1);
    const payload = {
      query,
      ascending,
      cursor,
      members: owner ? [current().owner_id] : [...members],
      start: dates.length ? dates[0].getTime() / 1000 : 0,
      end: end ? end.getTime() / 1000 : null,
    };
    try {
      const data = await api("/api/threads/" + thread + "/search", {
        method: "POST",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (request !== controller) return;
      if (!cursor) {
        $("hits").textContent = "共 " + data.total + " 条回复";
        results.replaceChildren();
        if (!data.total) {
          results.append(
            el("div", "no-results", "没有符合条件的回复"),
            action("more-results", "清空搜索条件", () => {
              input.value = "";
              members.clear();
              owner = false;
              dates = [];
              refresh();
            }),
          );
        }
      }
      for (const n of data.items) card(n, query);
      if (data.next) more(data.next, "加载更多");
    } catch (e) {
      if (request !== controller) return;
      if (!cursor) $("hits").textContent = "查找失败";
      more(cursor, "重试");
    }
  }
  function more(cursor, label) {
    const b = action("more-results", label, () => {
      b.remove();
      fetchPage(cursor);
    });
    results.append(b);
  }
  function refresh(delay = 0) {
    stop();
    $("clear").hidden = !input.value;
    $("sort").textContent = ascending ? "最早在前 ↑" : "最新在前 ↓";
    $("people").replaceChildren(
      icon(paths.users, "svg"),
      members.size ? "用户 " + members.size : "用户",
    );
    $("people").classList.toggle("on", !!members.size);
    const label = dates.length ? dates.map(day).join("–") : "日期";
    $("dates").replaceChildren(icon(paths.date, "svg"), label);
    $("dates").title = dates.map((d) => d.toLocaleDateString()).join(" – ");
    $("dates").classList.toggle("on", !!dates.length);
    $("owner").disabled = !current()?.owner_id;
    $("owner").title = $("owner").disabled ? "请先在用户管理中设置题主" : "只看题主";
    $("owner").classList.toggle("on", owner);
    $("hits").textContent = "正在查找…";
    results.replaceChildren();
    savedScroll = 0;
    timer = setTimeout(() => fetchPage(), delay);
  }
  function userList() {
    const pos = pop.scrollTop;
    pop.replaceChildren(el("div", "pop-label", "可多选 · 即时筛选"));
    for (const s of [null, ...current().members]) {
      const selected = s ? members.has(s.id) : !owner && !members.size;
      const b = action("pick", "", () => {
        owner = false;
        if (!s) members.clear();
        else if (selected) members.delete(s.id);
        else members.add(s.id);
        refresh();
        userList();
      });
      b.classList.toggle("enabled", selected);
      b.setAttribute("aria-pressed", selected);
      if (s) b.append(face(s));
      b.append(el("span", "picker-name", s ? s.display_name : "全部用户"));
      if (selected) b.append(icon(ICON_OK, "svg"));
      pop.append(b);
    }
    pop.scrollTop = pos;
  }
  function calendar() {
    const presets = el("div", "presets"),
      host = el("div");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    function apply(range) {
      dates = range.slice().sort((a, b) => a - b);
      hidePop();
      refresh();
    }
    for (const [label, days] of [
      ["不限", 0],
      ["今天", 1],
      ["近 7 天", 7],
      ["近 30 天", 30],
    ]) {
      presets.append(
        action("preset", label, () => {
          const from = new Date(today);
          from.setDate(today.getDate() - days + 1);
          apply(!days ? [] : days === 1 ? [today] : [from, today]);
        }),
      );
    }
    pop.append(
      presets,
      host,
      action("action", "应用日期", () => apply(picker.selectedDates)),
    );
    picker = new AirDatepicker(host, {
      inline: true,
      range: true,
      locale: window.NGA_DATE_LOCALE,
      minDate: new Date(2000, 0, 1),
      maxDate: today,
      selectedDates: dates.map((d) => new Date(d)),
      startDate: dates[0] || today,
      classes: "nga-datepicker",
    });
  }
  function toggle(kind) {
    const close = !pop.hidden && pop.dataset.kind === kind;
    hidePop();
    if (close) return;
    pop.dataset.kind = kind;
    pop.classList.toggle("calendar", kind === "dates");
    pop.hidden = false;
    if (kind === "dates") calendar();
    else userList();
  }
  $("people").onclick = () => toggle("people");
  $("dates").onclick = () => toggle("dates");
  $("owner").onclick = () => {
    owner = !owner;
    members.clear();
    refresh();
  };
  $("sort").onclick = () => {
    ascending = !ascending;
    refresh();
  };
  input.oninput = (e) => {
    if (!e.isComposing) refresh(230);
  };
  input.oncompositionend = () => refresh(230);
  $("clear").onclick = () => {
    input.value = "";
    input.focus();
    refresh();
  };
  $("find").onclick = () => (rail.hidden ? open() : show(false));
  $("closeRail").onclick = () => show(false);
  document.addEventListener("pointerdown", (e) => {
    if (!pop.hidden && !pop.contains(e.target) && !e.target.closest("#people,#dates")) hidePop();
  });
  document.addEventListener("keydown", (e) => {
    if (
      e.key !== "Escape" ||
      rail.hidden ||
      document.querySelector("dialog[open],.modal-root:not([hidden]),:popover-open")
    )
      return;
    if (!pop.hidden) hidePop();
    else show(false);
  });
  return { reset, sync, back: () => (results.childElementCount ? show(true) : open()) };
}
