// The inbox uses the same post IDs, avatars and reading menus as conversations.
function createInbox() {
  const body = $("main-body"),
    nav = $("subs"),
    feed = $("feed"),
    key = $("sub-key"),
    input = $("inbox-query");
  const current = () => state.subs.find((s) => s.id === state.activeSubId);
  const topic = (s) => s.label || s.title || "主题 " + s.tid;
  const total = () => state.subs.reduce((n, s) => n + s.unread, 0);
  const chatIcon =
    "M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-2 0-2-2V6q0-2 3-2 M7 11h.2m4.6 0h.2m4.6 0h.2";
  const moreIcon = "M5 12h.2M12 12h.2M19 12h.2";
  let unread = false,
    query = "",
    timer,
    returnPoint = null,
    searchOpen = false;
  const filtered = () => unread || !!query;
  const manual = new Set();

  function face(s) {
    const a = el("span", "list-face", Array.from(s.display_name.trim())[0] || "?");
    a.style.backgroundColor = conversations.displayedColor(s);
    return a;
  }
  function button(cls, label, run) {
    const b = el("button", cls);
    b.title = label;
    b.setAttribute("aria-label", label);
    b.onclick = run;
    return b;
  }
  function menuAt(e, entries) {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.type === "contextmenu") readingMenu(e.clientX, e.clientY, entries);
    else readingMenu(rect.right - 28, rect.bottom + 4, entries);
  }
  function menu(e, s) {
    menuAt(e, [
      ["查看楼层", "M4 6h16M4 12h16M4 18h16", () => openDrawer(s)],
      ["编辑订阅", "m4 16 13-13 4 4-13 13-5 1Z M14 6l4 4", () => openAddModal(s)],
      ["打开主题会话", chatIcon, () => openTopic(s)],
      [
        s.enabled ? "暂停追踪" : "恢复追踪",
        s.enabled ? "M8 5v14M16 5v14" : "M6 4v16l14-8Z",
        () => toggleEnabled(s),
      ],
      null,
      ["删除订阅", "M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3", () => deleteSub(s)],
    ]);
  }
  function more(label, run) {
    const b = button("list-icon", label, run);
    b.append(icon(moreIcon));
    return b;
  }
  function row(s, term) {
    const node = el("div", "sub-row");
    const id = s?.id ?? null;
    const open = button("sub-open", s ? s.display_name + " · " + topic(s) : "全部通知", () =>
      select(id),
    );
    node.setAttribute("aria-current", id === state.activeSubId);
    node.append(open);
    if (s) {
      node.dataset.subId = id;
      node.classList.toggle("sub-disabled", !s.enabled);
      const text = el("span", "sub-text"),
        name = el("b"),
        title = el("small");
      highlightText(name, s.display_name, term);
      const detail =
        term && String(s.author_uid).includes(term)
          ? "UID " + s.author_uid + " · " + topic(s)
          : term && String(s.tid).includes(term)
            ? "TID " + s.tid + " · " + topic(s)
            : topic(s);
      highlightText(title, detail, term);
      text.append(name, title);
      open.append(face(s), text);
      node.oncontextmenu = (e) => menu(e, s);
      if (!s.enabled) node.append(el("span", "sub-paused", "已暂停"));
    } else {
      open.id = "sub-all";
      const tray = el("span", "list-face list-tray");
      tray.append(icon("M3 13l4-9h10l4 9v7H3zM3 13h5l2 3h4l2-3h5"));
      open.append(tray, el("b", "sub-all-title", "全部通知"));
    }
    const n = s ? s.unread : total();
    if (n) node.append(el("span", "sub-unread", n > 99 ? "99+" : n));
    node.append(s ? more("订阅菜单", (e) => menu(e, s)) : el("span", "list-icon"));
    return node;
  }
  function sidebar() {
    if (state.activeSubId !== null && !current()) state.activeSubId = null;
    const term = key.value.trim().toLowerCase(),
      pos = nav.scrollTop;
    $("sub-clear").hidden = !key.value;
    $("subs-empty").hidden = !!state.subs.length || !!term;
    const matches = state.subs.filter((s) =>
      [s.display_name, s.author_name, s.title, s.label, s.tid, s.author_uid].some((x) =>
        String(x || "")
          .toLowerCase()
          .includes(term),
      ),
    );
    nav.replaceChildren();
    if (!term) nav.append(row(null, ""));
    nav.append(el("div", "sub-divider", (term ? "搜索结果" : "我的订阅") + " · " + matches.length));
    for (const s of matches) nav.append(row(s, term));
    if (term && !matches.length) nav.append(el("div", "inbox-none", "没有匹配的订阅"));
    nav.scrollTop = pos;
    header();
  }
  function header() {
    const s = current();
    $("inbox-title").textContent = s ? s.display_name : "全部通知";
    $("inbox-detail").textContent = s
      ? topic(s)
      : state.subs.length + " 条订阅 · " + total() + " 条未读";
    $("inbox-detail").title = $("inbox-detail").textContent;
    $("inbox-face").replaceChildren(...(s ? [face(s)] : []));
    $("inbox-all").setAttribute("aria-pressed", !unread);
    $("inbox-unread").setAttribute("aria-pressed", unread);
    $("inbox-room").hidden = $("inbox-menu").hidden = !s;
    // A global read action would be ambiguous inside keyword results.
    $("inbox-read").hidden = !!s || !!query;
    $("inbox-read").disabled = !total();
    $("inbox-info").textContent = unread
      ? "未读筛选中，点 ⋯ 标为已读"
      : s
        ? "UID " + s.author_uid + (s.enabled ? " · 正在追踪" : " · 已暂停追踪")
        : "最新回复在上方";
    $("inbox-search").hidden = !searchOpen;
    $("inbox-find").setAttribute("aria-expanded", searchOpen);
    $("inbox-count").textContent = state.feedLoading
      ? "正在查找…"
      : state.feed.length + (state.feedHasMore ? "+" : "") + " 条回复";
    const empty = $("feed-empty");
    empty.hidden = !!state.feed.length || state.feedLoading;
    empty.querySelector(".empty-title").textContent = query
      ? "未找到匹配的回复"
      : unread
        ? "暂无未读回复"
        : "未收到订阅通知";
    empty.querySelector(".empty-desc").textContent = filtered()
      ? "试试其他关键词或切换到全部"
      : "用户新的回复将会出现在这里";
    $("feed-more").hidden = !state.feedHasMore;
    $("feed-more").disabled = state.feedLoading;
    $("feed-more").textContent = state.feedLoading ? "正在加载…" : "加载更早的通知";
  }
  function reset() {
    clearTimeout(timer);
    manual.clear();
    body.scrollTop = 0;
    state.feed = [];
    state.feedHasMore = false;
    state.feedTailCursor = "";
    feed.replaceChildren();
    return loadFeedHead(true);
  }
  function select(id) {
    document.body.classList.remove("showleft");
    state.activeSubId = id;
    unread = searchOpen = false;
    query = input.value = "";
    sidebar();
    reset();
  }
  function toggleSearch() {
    searchOpen = !searchOpen;
    header();
    if (searchOpen) input.focus();
    else {
      clearTimeout(timer);
      input.value = "";
      if (query) {
        query = "";
        reset();
      }
    }
  }
  function position() {
    const top = body.getBoundingClientRect().top;
    const node = [...feed.querySelectorAll("article")].find(
      (a) => a.getBoundingClientRect().bottom > top,
    );
    return node
      ? {
          pid: node.dataset.pid,
          offset: node.getBoundingClientRect().top - top,
          scroll: body.scrollTop,
        }
      : null;
  }
  function restore(point) {
    if (!point) return;
    const node = feed.querySelector('[data-pid="' + point.pid + '"]');
    if (node)
      body.scrollTop +=
        node.getBoundingClientRect().top - body.getBoundingClientRect().top - point.offset;
    else body.scrollTop = point.scroll;
  }
  function openTopic(s, pid) {
    if (!s) return;
    returnPoint = {
      id: state.activeSubId,
      anchor: position(),
      side: nav.scrollTop,
      view: state.viewSince,
      limit: state.feed.length,
    };
    $("inbox-return").hidden = false;
    if (pid) conversations.locate(s.tid, pid);
    else conversations.openThread(s.tid);
  }
  function layout(chat) {
    clearTimeout(timer);
    for (const id of ["inbox-head", "inbox-foot", "sub-lookup"]) $(id).hidden = chat;
    document.querySelector(".main-head").hidden = !chat;
    $("inbox-search").hidden = chat || !searchOpen;
    document.body.classList.toggle("list-view", !chat);
    document.body.classList.remove("showleft");
    if (chat) {
      manual.clear();
      $("feed-empty").querySelector(".empty-title").textContent = "未收到订阅通知";
      $("feed-empty").querySelector(".empty-desc").textContent = "用户新的回复将会出现在这里";
    } else {
      if (returnPoint?.view !== state.viewSince) returnPoint = null;
      $("inbox-return").hidden = true;
      state.activeSubId = returnPoint?.id ?? null;
      if (!returnPoint) {
        unread = searchOpen = false;
        input.value = query = key.value = "";
      } else input.value = query;
    }
  }
  async function resume() {
    const point = returnPoint;
    returnPoint = null;
    sidebar();
    if (point) nav.scrollTop = point.side;
    await loadFeedHead(true, point?.limit);
    if (!conversations.active && state.activeSubId === point?.id) restore(point.anchor);
  }
  async function readAll(undo) {
    try {
      const result = await post(
        "/api/notifications/read-all" + (undo ? "?undo=" + encodeURIComponent(undo) : ""),
      );
      manual.clear();
      if (!conversations.active)
        for (const n of state.feed) {
          if (!undo) n.read_at ||= result.stamp;
          else if (n.read_at === undo) {
            n.read_at = null;
            manual.add(n.pid);
          }
        }
      await loadSubs();
      if (conversations.active) await conversations.load("refresh");
      else if (unread) await reset();
      else render();
      if (result.marked)
        toast(
          undo ? "已撤销" : "已将 " + result.marked + " 条通知标为已读",
          "",
          undo ? null : () => readAll(result.stamp),
        );
    } catch (e) {
      toast(e.message, "bad");
    }
  }
  async function changeRead(n) {
    if (n.read_at) {
      await post("/api/subscriptions/" + n.subscription_id + "/unread/" + n.pid);
      manual.add(n.pid);
      n.read_at = null;
    } else {
      await post("/api/threads/" + n.tid + "/read", { pids: [n.pid] });
      manual.delete(n.pid);
      n.read_at = true;
    }
    await loadSubs();
    if (conversations.active) return;
    if (unread) state.feed = state.feed.filter((item) => item.pid !== n.pid);
    else {
      const item = state.feed.find((item) => item.pid === n.pid);
      if (item) item.read_at = n.read_at;
    }
    render();
    if (!state.feed.length && state.feedHasMore) await loadFeedMore();
  }
  function messageMenu(e, n, s) {
    menuAt(e, [
      ["在主题会话中定位", chatIcon, () => openTopic(s, n.pid)],
      ["只看这条订阅", "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 8 0 1 1 16 0", () => select(s.id)],
      [n.read_at ? "标为未读" : "标为已读", "M3 5h18v14H3zM3 5l9 8 9-8", () => changeRead(n)],
      [
        "在 NGA 打开",
        "M5 19 19 5M7 5h12v12",
        () => window.open(n.url, "_blank", "noopener,noreferrer"),
        !n.url,
      ],
    ]);
  }
  function card(n, s, date) {
    const article = el("article", "msg");
    receipts.tag(article, n);
    const open = () => select(s.id);
    const avatar = button("msg-avatar", "查看 " + s.display_name, open);
    avatar.append(face(s));
    const words = el("div", "msg-main"),
      head = el("div", "msg-head");
    const author = button("msg-author", s.display_name, open);
    author.append(el("b", "", s.display_name));
    head.append(author);
    if (state.activeSubId === null) {
      const thread = button("msg-thread", "在主题会话中定位 · " + topic(s), () =>
        openTopic(s, n.pid),
      );
      thread.textContent = topic(s);
      head.append(el("span", "msg-separator", "/"), thread);
    }
    const meta = el("div", "msg-meta");
    const time = el("time", "", date.toTimeString().slice(0, 5));
    time.title = fullTime(date);
    meta.append(time);
    if (n.url) {
      const link = el("a", "msg-floor", n.floor_no > 0 ? "#" + n.floor_no : "原文");
      link.title = "在 NGA 打开";
      link.href = n.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.append(icon("M6 18 18 6M7 6h11v11"));
      meta.append(link);
    }
    meta.append(more("消息菜单", (e) => messageMenu(e, n, s)));
    head.append(meta);
    words.append(head);
    if (n.quote_text) {
      const quote = el("blockquote");
      highlightText(quote, n.quote_text, query);
      words.append(quote);
    }
    const text = el("div", "msg-body");
    appendContent(text, n.content || "");
    if (query)
      for (const child of [...text.childNodes]) {
        if (child.nodeType !== Node.TEXT_NODE) continue;
        const span = el("span");
        highlightText(span, child.data, query);
        child.replaceWith(span);
      }
    words.append(text);
    article.append(avatar, words);
    article.oncontextmenu = (e) => {
      if (!e.target.closest("a") && !getSelection().toString()) messageMenu(e, n, s);
    };
    return article;
  }
  function render(appended) {
    const point = !appended && body.scrollTop > 40 ? position() : null;
    if (!appended) feed.replaceChildren();
    const subs = new Map(state.subs.map((s) => [s.id, s]));
    const today = new Date(),
      yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    let day = feed.lastElementChild?.dataset.day;
    const nodes = document.createDocumentFragment();
    for (const n of appended || state.feed) {
      const s = subs.get(n.subscription_id);
      if (!s) continue;
      const date = n.ts ? new Date(n.ts * 1000) : new Date(n.created_at);
      if (day !== date.toDateString()) {
        day = date.toDateString();
        const prefix =
          day === today.toDateString()
            ? "今天 · "
            : day === yesterday.toDateString()
              ? "昨天 · "
              : "";
        nodes.append(
          el(
            "div",
            "msg-day",
            prefix +
              date.toLocaleDateString("zh-CN", {
                year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
                month: "long",
                day: "numeric",
              }),
          ),
        );
      }
      const node = card(n, s, date);
      node.dataset.day = day;
      nodes.append(node);
    }
    feed.append(nodes);
    header();
    restore(point);
    receipts.schedule();
  }
  function init() {
    $("inbox-back").append(icon("M15 5l-7 7 7 7"));
    $("inbox-back").onclick = () => document.body.classList.add("showleft");
    $("inbox-room").prepend(icon(chatIcon));
    $("inbox-room").onclick = () => openTopic(current());
    $("inbox-menu").append(icon(moreIcon));
    $("inbox-menu").onclick = (e) => menu(e, current());
    $("inbox-return").onclick = () => $("mode-list").click();
    $("inbox-read").prepend(icon("m2 12 5 5L17 6M11 15l2 2L23 6"));
    $("inbox-read").onclick = () => readAll();
    $("inbox-top").prepend(icon("M12 20V4m-7 7 7-7 7 7"));
    $("inbox-top").onclick = () => (body.scrollTop = 0);
    $("feed-more").onclick = loadFeedMore;
    for (const mode of [true, false])
      $(mode ? "inbox-unread" : "inbox-all").onclick = () => {
        if (unread === mode) return;
        unread = mode;
        query = input.value.trim();
        reset();
      };
    $("inbox-close").onclick = $("inbox-find").onclick = toggleSearch;
    key.oninput = () => {
      nav.scrollTop = 0;
      sidebar();
    };
    $("sub-clear").onclick = () => {
      key.value = "";
      sidebar();
      key.focus();
    };
    function search() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (query === input.value.trim()) return;
        query = input.value.trim();
        reset();
      }, 230);
    }
    input.oninput = (e) => {
      if (!e.isComposing) search();
    };
    input.oncompositionend = search;
    input.onkeydown = (e) => {
      if (e.key === "Escape") toggleSearch();
    };
  }
  return {
    init,
    layout,
    resume,
    render,
    sidebar,
    header,
    openTopic,
    filtered,
    autoRead: (pid) => !filtered() && !manual.has(pid),
    params(p) {
      p.set("by_post", "true");
      if (query) p.set("query", query);
      if (unread) p.set("unread", "true");
    },
    get unread() {
      return unread;
    },
  };
}
