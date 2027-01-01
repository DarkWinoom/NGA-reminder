"use strict";

function createConversations() {
  function art(i) {
    const [a, b, c] = [
      ["#9daaff", "#5654cc", "#303691"],
      ["#fbc282", "#e37651", "#9c4245"],
      ["#79dcd2", "#209f9e", "#126271"],
      ["#f5b3cf", "#bd79ad", "#704d90"],
      ["#92caff", "#5189d7", "#2c488f"],
    ][i];
    return (
      '<svg viewBox="0 0 48 48" class="thumb"><rect width="48" height="48" fill="' +
      a +
      '"/><circle cx="' +
      [33, 14, 34, 24, 12][i] +
      '" cy="15" r="8" fill="#fff4d9"/><path fill="' +
      b +
      '" d="' +
      [
        "M0 32 18 10 36 32 48 21",
        "M0 31 15 23 34 10 48 27",
        "M0 20Q20 34 48 20",
        "M0 25H48",
        "M0 30V14h8v14h9V18h12v6h5V9h9v15h5",
      ][i] +
      'V48H0Z"/><path fill="' +
      c +
      '" d="' +
      [
        "M0 24 19 39 39 24 48 31",
        "M0 36 24 23 48 39",
        "M0 32Q12 20 24 32T48 32",
        "M0 29 15 37 36 32 48 22",
        "M0 38h13V24h8v12h8V15h5v15h14",
      ][i] +
      'V48H0Z"/></svg>'
    );
  }
  function recommend(counts) {
    const total = counts.reduce((a, b) => a + b, 0);
    const singles = counts.filter((n) => n === 1).length;
    const grouped = total - singles;
    if (grouped === singles) return null;
    return grouped > singles
      ? {
          index: 0,
          reason:
            "你在 " +
            counts.filter((n) => n > 1).length +
            " 个帖子里订阅了多位用户，占全部 " +
            total +
            " 条订阅中的 " +
            grouped +
            " 条。",
        }
      : {
          index: 1,
          reason: "共 " + total + " 条订阅，其中 " + singles + " 条来自只订阅了一位用户的帖子。",
        };
  }

  const guide = $("mode-guide"),
    panel = $("thread-dialog");
  const body = $("main-body"),
    feed = $("feed"),
    jump = $("jump-new");
  const narrow = matchMedia("(max-width:720px)");
  const icons = {
    chat: "M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-2 0-2-2V6q0-2 3-2 M7 11h.2m4.6 0h.2m4.6 0h.2",
    list: "M4 6h.5M9 6h11M4 12h.5M9 12h11M4 18h.5M9 18h11",
  };
  const colors = ["#178d83", "#df8941", "#8570c9", "#db7084", "#5884c7", "#548998"];
  const displayedColor = (s) => (s.color || colors[s.id % colors.length]).toLowerCase();
  let active = false,
    tid = null,
    loaded = null,
    groups = new Map();
  // Keep three pages around the viewport. The latest IDs are independent of
  // this window so a refresh while reading history cannot replay old alerts.
  const windowSize = 3 * FEED_PAGE;
  let lastHeadRefresh = 0;
  let latestIds = new Set(),
    newer = false,
    pinned = false,
    pending = 0,
    divider = null,
    filter = null,
    restorePoint = null,
    target = null,
    signature = "";
  const scheduleRead = receipts.schedule;
  const up = $("jump-unread");
  const current = () => groups.get(tid);
  const clock = (d) =>
    d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const title = (group) => group.label || group.title || "主题 " + group.tid;
  const unread = (group) => group?.members.reduce((n, s) => n + s.unread, 0) || 0;

  function avatar(name, color) {
    const node = el("div", "avatar", Array.from(name.trim())[0] || "?");
    node.style.backgroundColor = color;
    return node;
  }

  // The active thread already receives notifications through loadFeedHead.
  // Use the sidebar snapshot for other threads, without polling each one.
  function notifyOthers(subs) {
    if (!browserNotifyReady() || (active && !loaded)) return;
    const previous = new Map(state.subs.map((s) => [s.id, s]));
    const updates = subs.filter((s) => {
      const old = previous.get(s.id);
      return (
        (active
          ? s.tid !== loaded || (filter && filter.id !== s.id)
          : inbox.filtered() || (state.activeSubId !== null && s.id !== state.activeSubId)) &&
        old &&
        s.pid &&
        s.pid !== old.pid &&
        s.unread > old.unread &&
        (s.ts > old.ts || (s.ts === old.ts && s.pid > old.pid))
      );
    });
    maybeBrowserNotify(
      updates.map((s) => ({
        ...s,
        content: s.preview,
        url: "https://bbs.nga.cn/read.php?tid=" + s.tid + "&pid=" + s.pid,
      })),
    );
  }

  function groupSubs() {
    const map = new Map();
    for (const sub of state.subs) {
      if (!map.has(sub.tid)) map.set(sub.tid, { ...sub, members: [], latest: sub });
      const group = map.get(sub.tid);
      group.members.push(sub);
      if (!group.title) group.title = sub.title;
      if (sub.ts > group.latest.ts || (sub.ts === group.latest.ts && sub.pid > group.latest.pid))
        group.latest = sub;
    }
    return map;
  }

  function help() {
    const rec = recommend([...groupSubs().values()].map((g) => g.members.length));
    $("reason").hidden = !rec;
    $("reason").textContent = rec?.reason || "";
    guide.querySelectorAll(".option").forEach((card, i) => {
      const match = rec?.index === i;
      card.classList.toggle("recommended", match);
      card.querySelector("h3 span")?.remove();
      if (match) card.querySelector("h3").append(el("span", "", "为你推荐"));
      const b = card.querySelector("button");
      const on = active === (i === 0);
      b.className = on ? "current" : "primary";
      b.textContent = on ? "当前模式" : "切换到" + (i ? "订阅列表" : "主题会话");
      if (on) b.prepend(icon(ICON_OK));
      b.onclick = () => {
        guide.close();
        setMode(i === 0);
      };
    });
    guide.showModal();
  }

  const trail = [];
  const search = createReplySearch(current, displayedColor, (pid) => visit(pid, true), narrow);

  function resetNavigation() {
    trail.length = 0;
    $("return").hidden = true;
    search.reset();
  }

  function visit(pid, fromSearch = false) {
    const top = body.getBoundingClientRect().top;
    const anchor = [...feed.querySelectorAll("article")].find(
      (a) => a.getBoundingClientRect().bottom > top,
    );
    const previous = fromSearch ? trail.findIndex((entry) => entry.fromSearch) : -1;
    if (previous >= 0) trail.splice(previous + 1);
    else if (anchor || fromSearch) {
      trail.push({
        fromSearch,
        pid: anchor ? Number(anchor.dataset.pid) : null,
        offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
        filter,
        restorePoint,
      });
    }
    if (!filter && !state.feedLoading && state.feed.some((n) => n.pid === pid)) {
      position(pid, undefined, true);
    } else locate(tid, pid, true, undefined, true);
  }

  function back() {
    const point = trail.pop();
    if (!point) return;
    if (point.fromSearch) search.back();
    if (
      !state.feedLoading &&
      filter?.id === point.filter?.id &&
      state.feed.some((n) => n.pid === point.pid)
    ) {
      position(point.pid, point.offset, false);
      return;
    }
    filter = current()?.members.find((s) => s.id === point.filter?.id) || null;
    restorePoint = filter ? point.restorePoint : null;
    if (point.pid) target = { tid, pid: point.pid, offset: point.offset, highlight: false };
    load("open");
  }

  function layout() {
    $("side-find").hidden = !active;
    $("match-count").hidden = true;
    $("find").hidden = !active || !current();
    document.body.classList.toggle("chat-view", active);
    $("subs").hidden = active;
    $("topics").hidden = !active;
    inbox.layout(active);
    $("thread-foot").hidden = !active;
    $("thread-back").hidden = !active;
    document.querySelector(".sidebar-head h2").textContent = active ? "主题会话" : "订阅列表";
    $("mode-chat").setAttribute("aria-pressed", active);
    $("mode-list").setAttribute("aria-pressed", !active);
    if (!active) {
      for (const id of [
        "thread-users",
        "thread-settings",
        "thread-link",
        "earlier",
        "jump-new",
        "jump-unread",
      ])
        $(id).hidden = true;
    }
  }

  async function setMode(value) {
    if (active === value) return;
    document.querySelector(".reading-menu")?.hidePopover();
    resetNavigation();
    clearFilter();
    active = value;
    try {
      localStorage.setItem("nga-view", active ? "chat" : "list");
    } catch {}
    state.feedRevision++;
    subRevision++;
    state.feedLoading = false;
    state.feed = [];
    state.feedTailCursor = "";
    state.activeSubId = null;
    loaded = null;
    feed.replaceChildren();
    $("feed-more").hidden = true;
    document.body.classList.toggle("topic-list", active && narrow.matches && !target);
    layout();
    if (active) {
      // Both modes now share the same subscription snapshot.
      if (!subsSignature || (target && !state.subs.some((s) => s.tid === target.tid))) {
        subsSignature = null;
        if (!(await loadSubs())) return;
      } else sidebar();
    } else {
      return inbox.resume();
    }
    if (value === active) await loadFeedHead(true);
  }

  // Polling and notifications continue while the dialog owns the visible changes.
  let refreshSidebar = false,
    reloadFeed = false,
    followFeed = false;
  function sidebar() {
    if (panel.open) {
      refreshSidebar = true;
      return;
    }
    groups = groupSubs();
    const sorted = [...groups.values()].sort(
      (a, b) => b.pinned - a.pinned || b.latest.ts - a.latest.ts || b.latest.pid - a.latest.pid,
    );
    if (target && groups.has(target.tid)) tid = target.tid;
    if (!current()) {
      resetNavigation();
      clearFilter();
      tid = sorted[0]?.tid ?? null;
      if (loaded && loaded !== tid) {
        state.feedRevision++;
        state.feedLoading = false;
        state.feed = [];
        feed.replaceChildren();
      }
    }
    if (filter) {
      const selected = current()?.members.find((s) => s.id === filter.id);
      if (!selected) clearFilter();
      else filter = selected;
    }
    if (!tid) document.body.classList.add("topic-list");
    $("subs-empty").hidden = !!tid;
    const nav = $("topics");
    nav.replaceChildren();
    search.sync();
    const term = $("topic-query").value.trim().toLowerCase();
    $("topic-clear").hidden = !$("topic-query").value;
    $("match-count").hidden = !term;
    const matches = (value) =>
      String(value || "")
        .toLowerCase()
        .includes(term);
    for (const g of sorted) {
      const users = term
        ? g.members.filter((s) => [s.display_name, s.author_name, s.author_uid].some(matches))
        : [];
      const topic = [title(g), g.title, g.tid].some(matches);
      if (!topic && !users.length) continue;
      const latest = g.latest;
      const row = el("button", "topic-row");
      row.setAttribute("aria-pressed", g.tid === tid);
      row.innerHTML = art(g.artwork ?? g.tid % 5);
      const info = el("div", "topic-info");
      const preview = latest.pid
        ? latest.display_name + "：" + (latest.preview || "[引用]")
        : "暂无回复";
      info.append(el("b", "", title(g)), el("span", "", preview));
      if (term) {
        highlightText(info.firstChild, title(g), term);
        const detail = users.length
          ? users.map((s) => s.display_name + " · UID " + s.author_uid).join("、")
          : matches(g.tid)
            ? "TID " + g.tid
            : g.title || preview;
        highlightText(info.lastChild, detail, term);
      }
      const d = new Date(latest.ts * 1000);
      const time = el(
        "time",
        "",
        !latest.ts
          ? ""
          : d.toDateString() === new Date().toDateString()
            ? clock(d)
            : d.getMonth() + 1 + "/" + d.getDate(),
      );
      const n = unread(g);
      if (n) time.append(el("em", "", n > 99 ? "99+" : n));
      if (g.pinned)
        info.firstChild.prepend(icon("M5 3h14l-3 4v5l4 3H4l4-3V7ZM12 15v7", "topic-pin"));
      const more = el("button", "topic-more", "⋯");
      more.setAttribute("aria-label", title(g) + " 的会话菜单");
      const show = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const r = more.getBoundingClientRect();
        topicMenu(g, r.right - 26, r.bottom);
      };
      row.oncontextmenu = show;
      more.onclick = show;
      row.append(info, time);
      row.title = title(g);
      row.onclick = () => {
        resetNavigation();
        const returning = document.body.classList.contains("topic-list");
        if (returning && g.tid === tid) {
          divider = firstUnread()?.unread_pid;
          signature = "";
        }
        document.body.classList.remove("topic-list");
        if (tid === g.tid && loaded === tid) {
          if (returning) messages(false);
          goLatest();
          return;
        }
        clearFilter();
        tid = g.tid;
        sidebar();
        loadFeedHead(true);
      };
      const wrap = el("div", "topic-wrap");
      wrap.append(row, more);
      nav.append(wrap);
    }
    $("match-count").textContent = nav.childElementCount
      ? "找到 " + nav.childElementCount + " 个主题"
      : "未找到匹配的主题或用户";
    header();
  }

  function header() {
    if (panel.open) return;
    const group = current();
    $("feed-title").textContent = group ? title(group) : "主题会话";
    $("feed-title").title = group ? title(group) : "";
    $("feed-sub").textContent = group ? "已订阅 " + group.members.length + " 位用户" : "";
    $("feed-more").hidden = true;
    $("feed-empty").hidden = !!state.feed.length || state.feedLoading;
    $("earlier").hidden = !state.feedHasMore || !state.feed.length;
    $("earlier").disabled = state.feedLoading;
    for (const id of ["find", "thread-users", "thread-settings", "thread-link"])
      $(id).hidden = !group;
    controls();
    if (!group) return;
    const owner = group.members.find((s) => s.id === group.owner_id);
    $("thread-leader").hidden = !owner;
    $("thread-leader").textContent = owner ? "题主 · " + owner.display_name : "";
    $("thread-link").href = "https://bbs.nga.cn/read.php?tid=" + tid;
  }

  function firstUnread() {
    return current()
      ?.members.filter((s) => s.unread_pid)
      .sort((a, b) => a.unread_ts - b.unread_ts || a.unread_pid - b.unread_pid)[0];
  }

  function controls() {
    if (!active || panel.open) return;
    $("return").hidden = !trail.length;
    $("return").textContent = trail.at(-1)?.fromSearch ? "↩ 返回搜索结果" : "↩ 返回上次阅读";
    const first = firstUnread();
    const node = first && feed.querySelector('[data-pid="' + first.unread_pid + '"]');
    up.hidden =
      !first ||
      !!filter ||
      !loaded ||
      !unread(current()) ||
      (node
        ? node.getBoundingClientRect().top >= body.getBoundingClientRect().top - 2
        : !state.feedHasMore || first.unread_ts > state.feed.at(-1)?.ts);
    if (!up.hidden) {
      const count = unread(current());
      up.textContent = "↑ " + (count > 99 ? "99+" : count) + " 条未读消息";
      up.title = "定位到首条未读，共 " + count + " 条未读消息";
    }
    jump.hidden = !tid || (!newer && nearBottom());
    jump.classList.toggle("hot", pending > 0);
    jump.textContent = pending ? "↓ " + pending + " 条新消息" : "↓ 回到最新";
    $("end-filter").hidden = !filter;
    $("thread-hint").textContent = filter ? "仅看 " + filter.display_name : "点击楼层可查看原帖";
  }

  function clearFilter() {
    filter = restorePoint = null;
  }

  function goLatest() {
    trail.length = 0;
    if (newer || state.feedLoading) return load("open");
    pinned = true;
    pending = 0;
    body.scrollTop = body.scrollHeight;
    controls();
    scheduleRead();
  }

  let highlightTimer;
  function position(pid, offset, highlight) {
    clearTimeout(highlightTimer);
    feed.querySelector(".located")?.classList.remove("located");
    feed.querySelector(".located-label")?.remove();
    const node = feed.querySelector('[data-pid="' + pid + '"]');
    if (!node) return;
    const line = node.previousElementSibling;
    const focus =
      !highlight && offset == null && line?.classList.contains("unread-divider") ? line : node;
    body.scrollTop +=
      focus.getBoundingClientRect().top -
      body.getBoundingClientRect().top -
      (offset ?? (highlight ? Math.max(18, body.clientHeight * 0.32) : 18));
    pinned = !newer && nearBottom();
    if (highlight) {
      node.classList.add("located");
      const label = el("span", "located-label", "已定位到此回复");
      node.querySelector(".chat-main").append(label);
      highlightTimer = setTimeout(() => {
        node.classList.remove("located");
        label.remove();
      }, 3000);
    }
    controls();
    scheduleRead();
  }

  async function locate(thread, pid, highlight = true, offset, internal = false) {
    if (!thread || !pid) return;
    if (!internal) resetNavigation();
    if ($("drawer").open) closeDrawer();
    if (panel.open) {
      panel.addEventListener("close", () => locate(thread, pid, highlight, offset), { once: true });
      panel.close();
      return;
    }
    document.body.classList.remove("topic-list");
    target = { tid: thread, pid, highlight, offset };
    clearFilter();
    if (!active) return setMode(true);
    if (!groups.has(thread)) await loadSubs();
    if (!groups.has(thread)) {
      target = null;
      toast("该主题已不在订阅列表中", "bad");
      return;
    }
    tid = thread;
    sidebar();
    return load("open");
  }

  function fromHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    const thread = Number(params.get("tid")),
      pid = Number(params.get("pid"));
    if (![thread, pid].every((n) => Number.isSafeInteger(n) && n > 0)) return;
    history.replaceState(null, "", location.pathname + location.search);
    return { tid: thread, pid, highlight: true };
  }

  async function load(action) {
    if (!active) return;
    if (loaded !== tid) action = "open";
    const opening = action === "open";
    if (!opening && state.feedLoading) return;
    const older = action === "older",
      forward = action === "newer";
    if ((older && !state.feedHasMore) || (forward && !newer)) return;
    const revision = ++state.feedRevision;
    const aim = opening ? target : null;
    if (opening) {
      target = null;
      if (aim && aim.tid !== tid) {
        toast("该主题已不在订阅列表中", "bad");
        return load("open");
      }
      if (loaded !== tid || !divider || (aim && !aim.highlight && aim.offset == null))
        divider = firstUnread()?.unread_pid;
      loaded = tid;
      latestIds.clear();
      pending = 0;
      signature = "";
      state.feed = [];
      state.feedHasMore = false;
      newer = false;
      pinned = !aim;
      feed.replaceChildren();
      jump.hidden = true;
    }
    state.feedLoading = !!tid;
    header();
    if (!tid) return;
    const params = new URLSearchParams({ tid, limit: FEED_PAGE + 1 });
    if (filter) params.set("subscription_id", filter.id);
    if (aim) params.set("around", aim.pid);
    if (older) params.set("before", state.feed.at(-1).cursor);
    if (forward) params.set("after", state.feed[0].cursor);
    try {
      const result = await api("/api/notifications?" + params);
      if (revision !== state.feedRevision) return;
      const more = result.length > FEED_PAGE;
      const page = forward ? result.slice(-FEED_PAGE) : result.slice(0, FEED_PAGE);
      let bottom = opening && !aim;
      if (aim) {
        if (!result.some((n) => n.pid === aim.pid)) {
          toast("该回复已删除或不在当前订阅时间内", "bad");
          return load("open");
        }
        state.feed = result;
        state.feedHasMore = result.at(-1).has_older;
        newer = result[0].has_newer;
        latestIds = new Set(current().members.map((s) => s.pid));
        lastHeadRefresh = 0;
      } else if (older) {
        const combined = state.feed.concat(page);
        newer ||= combined.length > windowSize;
        state.feed = combined.slice(-windowSize);
        state.feedHasMore = more;
      } else if (forward) {
        const combined = page.concat(state.feed);
        state.feedHasMore ||= combined.length > windowSize;
        state.feed = combined.slice(0, windowSize);
        newer = more;
        if (!newer) pending = 0;
      } else {
        lastHeadRefresh = Date.now();
        const known = page.findIndex((n) => latestIds.has(n.pid));
        const arrived = opening ? [] : page.slice(0, known < 0 ? page.length : known);
        latestIds = new Set(page.map((n) => n.pid));
        if (arrived.length) {
          maybeBrowserNotify(arrived);
          bottom = pinned && !newer && !trail.length;
          if (!bottom) {
            pending += arrived.length;
            newer = true;
          }
        }
        if (bottom) {
          if (!opening && !divider) divider = firstUnread()?.unread_pid;
          state.feed = page;
          state.feedHasMore = more;
          newer = false;
        } else if (!newer) {
          state.feed = more ? page.concat(state.feed.slice(FEED_PAGE)) : page;
          state.feedHasMore = more && (state.feedHasMore || state.feed.length === FEED_PAGE);
        }
      }
      messages(bottom);
      if (aim) position(aim.pid, aim.offset, aim.highlight);
    } catch (err) {
      if (revision === state.feedRevision) {
        if (opening) loaded = null;
        toast(err.message, "bad");
      }
    } finally {
      if (revision === state.feedRevision) {
        state.feedLoading = false;
        header();
      }
    }
  }

  const actions = createTopicActions({
    art,
    title,
    displayedColor,
    group: (id) => groups.get(id),
    view(id) {
      if (!active || !groups.has(id)) return;
      resetNavigation();
      clearFilter();
      $("topic-query").value = "";
      document.body.classList.remove("topic-list");
      tid = id;
      sidebar();
      load("open");
    },
    removed(id) {
      if (active && loaded === id) load("open");
    },
  });

  function topicMenu(g, x, y) {
    readingMenu(x, y, [
      [
        g.pinned ? "取消置顶" : "置顶会话",
        "M5 3h14l-3 4v5l4 3H4l4-3V7ZM12 15v7",
        async () => {
          await api("/api/threads/" + g.tid, {
            method: "PATCH",
            body: JSON.stringify({ pinned: !g.pinned }),
          });
          await loadSubs();
        },
      ],
      ["标为已读", "m3 12 5 5 12-12M13 17l8-8", () => markAll(g.tid), !unread(g)],
      ...actions.entries(g),
    ]);
  }

  async function markAll(thread, undo) {
    try {
      const result = await post(
        "/api/threads/" + thread + "/read-all" + (undo ? "?undo=" + encodeURIComponent(undo) : ""),
      );
      await loadSubs();
      if (active && tid === thread) {
        divider = undo ? firstUnread()?.unread_pid : null;
        if (!undo) pending = 0;
        const anchor = [...feed.querySelectorAll("article")].find(
          (a) => a.getBoundingClientRect().bottom > body.getBoundingClientRect().top,
        );
        if (undo && anchor && !filter) {
          await locate(
            thread,
            Number(anchor.dataset.pid),
            false,
            anchor.getBoundingClientRect().top - body.getBoundingClientRect().top,
          );
        } else {
          for (const n of state.feed) {
            if (!undo) n.read_at ||= result.stamp;
            else if (n.read_at === undo) n.read_at = null;
          }
          messages(false);
        }
      }
      if (result.marked)
        toast(
          undo ? "已撤销" : "已将本帖标为已读",
          "",
          undo ? null : () => markAll(thread, result.stamp),
        );
    } catch (e) {
      toast(e.message, "bad");
    }
  }

  function restoreFilter() {
    if (!restorePoint) return;
    const { pid, offset } = restorePoint;
    clearFilter();
    if (pid) locate(tid, pid, false, offset);
    else load("open");
  }

  function bindMessageMenu(bubble, n) {
    function show(x, y) {
      const sub = current()?.members.find((s) => s.id === n.subscription_id);
      if (!sub) return;
      const copy = async (text) => {
        await navigator.clipboard.writeText(text);
        toast("已复制");
      };
      readingMenu(x, y, [
        [
          "复制回复内容",
          "M8 8h12v13H8zM16 5V3H4v13h2",
          () => copy(n.content || n.quote_text || ""),
        ],
        [
          "复制楼层链接",
          "M9 15l6-6M7 11l-2 2a4 4 0 0 0 6 6l2-2M11 7l2-2a4 4 0 0 1 6 6l-2 2",
          () => copy(n.url),
          !n.url,
        ],
        [
          "在 NGA 中查看",
          "M14 4h6v6m0-6L10 14M9 5H4v15h15v-5",
          () => window.open(n.url, "_blank", "noopener,noreferrer"),
          !n.url,
        ],
        null,
        [
          filter ? "取消筛选" : "只看该用户",
          "M16 8a4 4 0 1 0-8 0 4 4 0 0 0 8 0M4 21a8 8 0 1 1 16 0",
          () => {
            if (filter) return restoreFilter();
            trail.length = 0;
            restorePoint = {
              pid: n.pid,
              offset:
                bubble.closest("article").getBoundingClientRect().top -
                body.getBoundingClientRect().top,
            };
            filter = sub;
            load("open");
          },
        ],
        ["查看用户楼层", "M4 5h16M4 12h16M4 19h16", () => openDrawer(sub)],
      ]);
    }
    bubble.oncontextmenu = (e) => {
      e.preventDefault();
      show(e.clientX, e.clientY);
    };
    let timer;
    bubble.onpointerdown = (e) => {
      if (e.pointerType === "touch") timer = setTimeout(() => show(e.clientX, e.clientY), 520);
    };
    bubble.onpointerup = bubble.onpointercancel = bubble.onpointermove = () => clearTimeout(timer);
  }

  function settings(mode, subId) {
    const group = current();
    if (!group) return;
    const target = group.tid;
    const members = () => state.subs.filter((s) => s.tid === target);
    const box = $("thread-options");
    const feedback = $("thread-feedback");
    const patch = (path, fields) => api(path, { method: "PATCH", body: JSON.stringify(fields) });
    const threadPath = "/api/threads/" + target;
    const palette = [
      ["#178d83", "青绿"],
      ["#df8941", "橙"],
      ["#8570c9", "紫"],
      ["#db7084", "玫红"],
      ["#5884c7", "蓝"],
      ["#407448", "松绿"],
      ["#a24d40", "砖红"],
      ["#486483", "青灰"],
    ];
    const crown = "M3 6l5 5 4-7 4 7 5-5-2 11H5ZM6 20h12";
    const pen = "m4 16 12-12a2 2 0 0 1 4 4L8 20l-5 1ZM14 6l4 4";
    let busy = false;
    let draftUid = "";
    let editId = null;

    function button(text, action, cls = "", path = "", hint = text) {
      const b = el("button", cls, text);
      b.type = "button";
      b.onclick = action;
      if (path) b.prepend(icon(path));
      if (hint !== text) {
        b.title = hint;
        b.setAttribute("aria-label", hint);
      }
      return b;
    }

    function input(label, placeholder, value = "") {
      const field = el("input", "v-input");
      field.setAttribute("aria-label", label);
      field.placeholder = placeholder;
      field.value = value;
      field.autocomplete = "off";
      field.maxLength = 80;
      return field;
    }

    function status(text = "", error = false) {
      feedback.hidden = !text;
      feedback.classList.toggle("bad", error);
      feedback.textContent = text;
    }

    // Keep all mutations scoped to the thread that opened this dialog.
    async function commit(request, { close = false, reload = false, added = false, update } = {}) {
      if (busy) return;
      busy = true;
      box.setAttribute("aria-busy", "true");
      if (added) status(state.configured ? "正在核验主题和用户…" : "正在添加订阅…");
      try {
        const result = await request();
        const refreshed = await loadSubs();
        if (!refreshed) {
          if (panel.dataset.session === session) status("已保存，列表暂未刷新，请稍后重新打开。");
          return;
        }
        if (panel.open) reloadFeed ||= reload;
        else if (active) {
          if (reload || loaded !== tid) load("open");
          else messages(false);
        }
        if (!panel.open || panel.dataset.session !== session) return;
        if (close || tid !== target || !members().length) {
          panel.close();
          return;
        }
        status();
        if (update) {
          update(result);
          return;
        }
        editId = null;
        if (added) draftUid = "";
        people();
        if (added) {
          const list = box.querySelector(".people-list");
          list.lastElementChild?.scrollIntoView({ block: "nearest" });
          status(describeFetch(result));
        }
      } catch (err) {
        if (panel.open && panel.dataset.session === session) status(err.message, true);
        else toast(err.message, "bad");
      } finally {
        busy = false;
        if (panel.dataset.session === session) box.removeAttribute("aria-busy");
      }
    }

    function editor(person, quick = false) {
      const options = [...palette];
      let color = displayedColor(person);
      if (!options.some(([hex]) => hex === color)) options.push([color, "当前颜色"]);
      const card = el("form", "edit-card");
      const label = el("label", "nickname", "昵称");
      const name = input("昵称", "留空使用 NGA 昵称", person.alias || "");
      const preview = quick
        ? avatar(person.display_name, color)
        : box.querySelector(".editing .avatar");
      const row = el("div", "palette");
      const actions = el("div", "edit-actions");
      function update() {
        if (preview) {
          preview.style.backgroundColor = color;
          preview.textContent = Array.from(name.value.trim() || person.author_name || "UID")[0];
        }
        row.querySelectorAll("button").forEach((b, i) => {
          const picked = color === options[i][0];
          b.setAttribute("aria-pressed", picked);
          b.replaceChildren();
          if (picked) b.append(icon(ICON_OK));
        });
      }
      name.oninput = update;
      if (quick) {
        const r = el("span", "quick-name");
        r.append(preview, name);
        label.append(r);
      } else label.append(name);
      for (const [hex, hue] of options) {
        const b = button(
          "",
          () => {
            color = hex;
            update();
          },
          "tone",
          "",
          hue,
        );
        b.style.backgroundColor = hex;
        row.append(b);
      }
      const cancel = () => {
        if (quick) panel.close();
        else {
          editId = null;
          people();
        }
      };
      const submit = el("button", "primary", "保存修改");
      submit.type = "submit";
      card.onsubmit = (e) => {
        e.preventDefault();
        const fields = {
          alias: name.value.trim(),
          color: color === displayedColor(person) ? person.color : color,
        };
        commit(() => patch("/api/subscriptions/" + person.id, fields), { close: quick });
      };
      actions.append(button("取消", cancel, "secondary"), submit);
      card.append(label, el("div", "color-label", "头像颜色"), row, actions);
      update();
      return card;
    }

    function leastUsed(extra = []) {
      const used = new Map(palette.map(([hex]) => [hex, 0]));
      for (const person of members()) {
        const hex = displayedColor(person);
        if (used.has(hex)) used.set(hex, used.get(hex) + 1);
      }
      for (const { color } of extra) used.set(color, used.get(color) + 1);
      return [...used].sort((a, b) => a[1] - b[1])[0][0];
    }

    function addUser() {
      const form = el("form", "add-user");
      const uid = input("用户 ID", "输入 NGA 用户 ID", draftUid);
      uid.inputMode = "numeric";
      uid.maxLength = 19;
      const submit = el("button", "primary", "新增订阅");
      submit.prepend(icon("M12 5v14M5 12h14"));
      submit.type = "submit";
      const hint = el("div", "hint", "新用户自动使用本帖中较少使用的颜色");
      const sample = el("i");
      sample.style.backgroundColor = leastUsed();
      hint.prepend(sample);
      form.append(uid, submit);
      uid.oninput = () => {
        draftUid = uid.value;
        status();
      };
      form.onsubmit = (e) => {
        e.preventDefault();
        const raw = uid.value.trim();
        const id = Number(raw);
        if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(id)) {
          status("请输入有效的数字 UID", true);
          uid.focus();
          return;
        }
        if (members().some((s) => s.author_uid === id)) {
          status("该用户已在本帖订阅", true);
          uid.focus();
          return;
        }
        commit(
          () =>
            post("/api/subscriptions", {
              tid: target,
              author_uid: id,
              color: leastUsed(),
              create_only: true,
            }),
          { added: true, reload: true },
        );
      };
      box.append(form, hint, feedback);
    }

    function tools(person, trigger, detail) {
      const path = "/api/subscriptions/" + person.id;
      const menu = el("div", "member-menu");
      menu.popover = "auto";
      trigger.popoverTargetElement = menu;
      function position() {
        const r = trigger.getBoundingClientRect();
        const h = menu.offsetHeight;
        menu.style.left = Math.max(8, r.right - menu.offsetWidth) + "px";
        menu.style.top =
          Math.max(8, r.bottom + h + 12 > innerHeight ? r.top - h - 5 : r.bottom + 5) + "px";
        menu.style.visibility = "visible";
      }
      const hide = () => menu.hidePopover();
      function actions() {
        menu.replaceChildren(
          button(
            "查看楼层",
            () => {
              hide();
              openDrawer(person);
            },
            "",
            "M4 5h16M4 12h16M4 19h16",
          ),
          button(
            person.enabled ? "暂停追踪" : "恢复追踪",
            () => {
              hide();
              commit(() => patch(path, { enabled: !person.enabled }), {
                update: () => {
                  person = members().find((s) => s.id === person.id);
                  if (!person) return people();
                  detail.textContent = userDetail(person);
                },
              });
            },
            "",
            person.enabled ? "M8 5v14M16 5v14" : "M6 4l13 8-13 8Z",
          ),
          button(
            "移除订阅",
            () => {
              menu.replaceChildren(
                el("span", "", "移除订阅并删除本地记录？"),
                button(
                  "确认移除",
                  () => {
                    hide();
                    commit(() => api(path, { method: "DELETE" }), { reload: true });
                  },
                  "danger",
                ),
                button("取消", hide),
              );
              position();
              menu.lastElementChild.focus();
            },
            "danger",
            "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
          ),
        );
      }
      menu.onbeforetoggle = (e) => {
        if (e.newState === "open") {
          menu.style.visibility = "hidden";
          actions();
        }
      };
      menu.ontoggle = () => {
        if (menu.matches(":popover-open")) position();
      };
      return menu;
    }

    function userDetail(s) {
      return "UID " + s.author_uid + (s.enabled ? "" : " · 已暂停");
    }

    function syncOwner() {
      const owner = members()[0]?.owner_id;
      for (const b of box.querySelectorAll("[data-owner]")) {
        const selected = Number(b.dataset.owner) === owner;
        b.className = selected ? "crowned" : "set-owner";
        b.setAttribute("aria-pressed", selected);
        b.title = selected ? "取消题主" : "设为题主";
        b.setAttribute("aria-label", b.title);
        b.replaceChildren(icon(crown), selected ? "题主" : "设为题主");
      }
    }

    let draftBatch = "";
    function memberTabs(batch) {
      const tabs = el("div");
      tabs.id = "switch";
      tabs.append(
        button("已订阅用户", () => people(), batch ? "" : "on"),
        button("批量添加", () => batchForm(), batch ? "on" : ""),
      );
      box.replaceChildren(el("div", "context", title(group)), tabs);
      status();
    }

    function batchForm() {
      if (busy) return;
      memberTabs(true);
      const area = el("div", "batch-add"),
        field = el("textarea", "v-input");
      field.placeholder = "粘贴数字 UID 或 NGA 用户主页链接，用空格、逗号或换行分隔";
      field.setAttribute("aria-label", "批量用户 ID");
      field.rows = 4;
      field.value = draftBatch;
      const summary = el("div", "summary"),
        list = el("div", "outcome"),
        footer = el("div", "manager-bottom");
      const submit = button("添加", null, "primary");
      footer.append(el("small", "", "自动分配头像颜色，每次最多新增 50 人"), submit);
      area.append(field, summary, list, footer, feedback);
      box.append(area);
      function preview() {
        draftBatch = field.value;
        status();
        const tokens = draftBatch.split(/[\s,，;；、]+/).filter(Boolean);
        const known = new Set(members().map((s) => s.author_uid)),
          seen = new Set(),
          additions = [];
        let invalid = 0,
          skipped = 0;
        list.replaceChildren();
        for (const token of tokens) {
          const uid = parseMemberId(token);
          let label = "可添加",
            kind = "ok";
          if (!uid) {
            invalid++;
            label = "格式有误";
            kind = "warn";
          } else if (known.has(uid) || seen.has(uid)) {
            skipped++;
            label = known.has(uid) ? "已订阅" : "输入重复";
            kind = "neutral";
          } else {
            seen.add(uid);
            if (additions.length < 50) additions.push({ uid, color: leastUsed(additions) });
          }
          if (list.childElementCount >= 200) continue;
          const row = el("div", "id-row");
          row.append(
            el("span", "", uid ? "UID " + uid : token),
            el("span", "state " + kind, label),
          );
          list.append(row);
        }
        if (tokens.length > 200) list.append(el("small", "", "仅预览前 200 项"));
        summary.replaceChildren(
          el("b", "", "可添加 " + seen.size + " 人"),
          el("small", "", "跳过 " + skipped + " 项 · 格式有误 " + invalid + " 项"),
        );
        submit.textContent = seen.size > 50 ? "请分批添加" : "添加 " + seen.size + " 人";
        submit.disabled = !seen.size || seen.size > 50;
        submit.onclick = () => {
          if (busy) return;
          field.disabled = true;
          submit.disabled = true;
          status(state.configured ? "正在核验用户并同步回复…" : "正在添加订阅…");
          commit(() => post(threadPath + "/members", { members: additions }), {
            reload: true,
            update: (result) => {
              draftBatch = "";
              editId = null;
              people();
              status(
                "已添加 " +
                  result.added +
                  " 人" +
                  (result.skipped ? "，跳过 " + result.skipped + " 人" : "") +
                  (result.pending ? "，其中 " + result.pending + " 人待同步回复" : "") +
                  offlineNotice(),
              );
            },
          }).finally(() => {
            field.disabled = false;
            submit.disabled = false;
          });
        };
      }
      field.oninput = preview;
      preview();
      field.focus();
    }

    function people() {
      const pos = box.querySelector(".people-list")?.scrollTop || 0;
      memberTabs(false);
      addUser();
      const heading = el("div", "members-title");
      heading.append(
        el("b", "", "已订阅用户 · " + members().length),
        el("span", "", "题主的回复显示在右侧"),
      );
      const list = el("div", "people-list");
      box.append(heading, list);
      for (const s of members()) {
        const detail = el("small", "", userDetail(s));
        const entry = el("div", "member" + (editId === s.id ? " editing" : ""));
        const line = el("div", "member-line"),
          who = el("div", "who");
        who.append(el("strong", "", s.display_name), detail);
        const choose = button("", () =>
          commit(
            () =>
              patch(threadPath, {
                owner_id: choose.getAttribute("aria-pressed") === "true" ? null : s.id,
              }),
            { update: syncOwner },
          ),
        );
        choose.dataset.owner = s.id;
        const pencil = button(
          "",
          () => {
            editId = editId === s.id ? null : s.id;
            people();
            box.querySelector(".nickname input")?.focus();
          },
          "pencil",
          pen,
          "编辑 " + s.display_name,
        );
        const more = button("", null, "more", "M5 12h.2M12 12h.2M19 12h.2", "更多操作");
        line.append(avatar(s.display_name, displayedColor(s)), who, choose, pencil, more);
        entry.append(line);
        list.append(entry);
        if (editId === s.id) entry.append(editor(s));
        entry.append(tools(s, more, detail));
      }
      syncOwner();
      list.scrollTop = pos;

      list.querySelector(".editing")?.scrollIntoView({ block: "nearest" });
    }

    function topic() {
      const form = el("form");
      const label = el("label", "nickname", "主题别名");
      const name = input("主题别名", group.title || "主题 " + target, group.label || "");
      label.append(name);
      const choices = el("div", "art-choices");
      let chosen = group.artwork ?? target % 5;
      const refresh = () =>
        [...choices.children].forEach((b, i) => b.setAttribute("aria-pressed", i === chosen));
      ["山峰", "夕阳", "海浪", "湖畔", "城市"].forEach((name, i) => {
        const b = button(
          "",
          () => {
            chosen = i;
            refresh();
          },
          "",
          "",
          name,
        );
        b.innerHTML = art(i);
        choices.append(b);
      });
      refresh();
      const submit = el("button", "primary", "保存");
      submit.type = "submit";
      form.onsubmit = (e) => {
        e.preventDefault();
        commit(() => patch(threadPath, { label: name.value.trim(), artwork: chosen }), {
          close: true,
        });
      };
      form.append(label, el("div", "color-label", "主题头像"), choices, submit);
      box.replaceChildren(form);
    }

    const session = String(Number(panel.dataset.session || 0) + 1);
    panel.dataset.session = session;
    panel.append(feedback);
    panel.className = mode;
    box.removeAttribute("aria-busy");
    status();
    $("thread-heading").textContent = { quick: "编辑订阅", people: "用户管理", topic: "主题管理" }[
      mode
    ];
    if (mode === "quick") {
      const person = members().find((s) => s.id === subId);
      if (!person) return;
      box.replaceChildren(
        el("div", "context", title(group) + " · UID " + person.author_uid),
        editor(person, true),
      );
    } else if (mode === "people") people();
    else topic();
    panel.showModal();
  }

  function message(n, date) {
    const sub = current().members.find((s) => s.id === n.subscription_id);
    const name = sub?.display_name || n.author_name || "UID " + n.author_uid;
    const mine = n.subscription_id === current().owner_id;
    const row = el("article", mine ? "chat-msg mine" : "chat-msg");
    receipts.tag(row, n);
    const meta = el("div", "chat-meta");
    meta.append(el("b", "", name));
    if (mine) meta.append(el("span", "owner-tag", "题主"));
    const time = el("time", "", clock(date));
    time.title = fullTime(date);
    meta.append(time);
    if (n.url) {
      const link = el("a", "", n.floor_no > 0 ? "#" + n.floor_no + " ↗" : "原文 ↗");
      link.href = n.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      meta.append(link);
    }
    const bubble = el("div", "bubble");
    bindMessageMenu(bubble, n);
    appendContent(bubble, n.content || "");
    if (n.quote_text) {
      const quote = el("blockquote", "", n.quote_text);
      if (n.quote_pid) {
        const link = el("button", "quote-link");
        link.title = "定位到引用的回复";
        quote.prepend(icon("M10 5l-6 6 6 6M4 11h10q6 0 6 7v2", "svg"));
        link.append(quote);
        link.onclick = () => visit(n.quote_pid);
        bubble.prepend(link);
      } else bubble.prepend(quote);
    }
    const main = el("div", "chat-main");
    main.append(meta, bubble);
    const edit = el("button", "avatar", Array.from(name.trim())[0] || "?");
    edit.style.backgroundColor = sub
      ? displayedColor(sub)
      : colors[n.subscription_id % colors.length];
    edit.title = "编辑订阅 · " + name;
    edit.setAttribute("aria-label", edit.title);
    edit.setAttribute("aria-haspopup", "dialog");
    edit.onclick = () => settings("quick", n.subscription_id);
    row.append(edit, main);
    return row;
  }

  function nearBottom() {
    return body.scrollHeight - body.scrollTop - body.clientHeight < 45;
  }

  function messages(bottom) {
    if (panel.open) {
      followFeed ||= bottom;
      return;
    }
    const key = JSON.stringify([
      tid,
      divider,
      filter?.id,
      current()?.owner_id,
      current()?.members.map((s) => [s.display_name, s.color]),
      state.feed.map((n) => [
        n.pid,
        n.floor_no,
        n.content,
        n.quote_text,
        n.quote_pid,
        n.alias,
        n.author_name,
        n.color,
        !!n.read_at,
      ]),
    ]);
    if (!bottom && signature === key) {
      scheduleRead();
      return;
    }
    signature = key;
    const follow = bottom || (pinned && !newer);
    const top = body.getBoundingClientRect().top;
    const anchor =
      !follow &&
      [...feed.querySelectorAll("article")].find((a) => a.getBoundingClientRect().bottom > top);
    const offset = anchor && anchor.getBoundingClientRect().top;
    header();
    // Preserve nodes for unchanged posts, including loaded images and text selections.
    const existing = new Map(
      [...feed.querySelectorAll("article")].map((node) => [node.dataset.pid, node]),
    );
    let cursor = feed.firstChild,
      day = "";
    function place(node) {
      if (node !== cursor) feed.insertBefore(node, cursor);
      cursor = node.nextSibling;
    }
    for (const n of [...state.feed].reverse()) {
      const d = n.ts ? new Date(n.ts * 1000) : new Date(n.created_at);
      if (day !== d.toDateString()) {
        day = d.toDateString();
        const label = day === new Date().toDateString() ? "今天" : d.toLocaleDateString("zh-CN");
        place(
          cursor?.classList.contains("chat-day") && cursor.textContent === label
            ? cursor
            : el("div", "chat-day", label),
        );
      }
      if (!filter && n.pid === divider)
        place(
          cursor?.classList.contains("unread-divider")
            ? cursor
            : el("div", "unread-divider", "以下是新消息"),
        );
      const sub = current().members.find((s) => s.id === n.subscription_id);
      const stamp = JSON.stringify([
        n.floor_no,
        n.url,
        n.content,
        n.quote_text,
        n.quote_pid,
        sub?.display_name,
        sub?.color,
        current().owner_id,
      ]);
      let node = existing.get(String(n.pid));
      if (!node || node.renderKey !== stamp) node = message(n, d);
      node.renderKey = stamp;
      if (n.read_at) delete node.dataset.unread;
      else node.dataset.unread = "true";
      place(node);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    pinned = follow;
    if (follow) body.scrollTop = body.scrollHeight;
    else if (anchor) {
      const same = feed.querySelector('[data-pid="' + anchor.dataset.pid + '"]');
      if (same) body.scrollTop += same.getBoundingClientRect().top - offset;
    }
    jump.hidden = !newer && nearBottom();
    scheduleRead();
  }

  function init() {
    try {
      active = localStorage.getItem("nga-view") === "chat";
    } catch {}
    target = fromHash();
    if (target) active = true;
    window.addEventListener("hashchange", () => {
      const t = fromHash();
      if (t) locate(t.tid, t.pid);
    });
    document.body.classList.toggle("topic-list", active && narrow.matches && !target);
    layout();
    for (const b of document.querySelectorAll(".mode-tabs button"))
      b.prepend(icon(icons[b.dataset.i]));
    $("mode-chat").onclick = () => setMode(true);
    $("mode-list").onclick = () => setMode(false);
    $("mode-help").onclick = help;
    const closeMenu = () => panel.querySelector(":popover-open")?.hidePopover();
    panel.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    panel.addEventListener("close", () => {
      if (panel.open || !active) return;
      const reload = reloadFeed,
        bottom = followFeed;
      reloadFeed = followFeed = false;
      if (refreshSidebar) sidebar();
      else header();
      refreshSidebar = false;
      if (reload || loaded !== tid) load("open");
      else messages(bottom);
    });
    for (const dialog of [guide, panel]) {
      dialog.querySelector("[data-dismiss]").onclick = () => dialog.close();
      dialog.addEventListener("close", scheduleRead);
      dialog.onclick = (e) => {
        if (e.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          dialog.close();
      };
    }
    guide
      .querySelectorAll("[data-symbol]")
      .forEach((n) => n.prepend(icon(icons[n.dataset.symbol])));
    guide
      .querySelectorAll("[data-art]")
      .forEach((n) => n.insertAdjacentHTML("afterbegin", art(+n.dataset.art)));
    guide
      .querySelectorAll("[data-user]")
      .forEach((n) => n.prepend(avatar("松青远"[n.dataset.user], colors[n.dataset.user])));
    $("thread-back").append(icon("M15 5l-7 7 7 7"));
    $("thread-back").onclick = () => {
      resetNavigation();
      document.body.classList.add("topic-list");
    };
    $("return").onclick = back;
    $("topic-query").oninput = sidebar;
    $("topic-clear").onclick = () => {
      $("topic-query").value = "";
      sidebar();
      $("topic-query").focus();
    };
    $("thread-settings").onclick = () => settings("topic");
    $("thread-users").onclick = () => settings("people");
    $("earlier").onclick = () => load("older");
    jump.textContent = "↓ 回到最新";
    jump.onclick = goLatest;
    up.onclick = () => {
      const first = firstUnread();
      if (first) locate(tid, first.unread_pid, false);
    };
    $("end-filter").onclick = restoreFilter;
    body.addEventListener(
      "scroll",
      () => {
        if (!active || !body.clientHeight || !state.feed.length) return;
        pinned = !newer && nearBottom();
        controls();
        scheduleRead();
        if (state.feedLoading || body.scrollHeight <= body.clientHeight) return;
        if (body.scrollTop < 100 && state.feedHasMore) load("older");
        else if (newer && body.scrollHeight - body.clientHeight - body.scrollTop < 100)
          load("newer");
      },
      { passive: true },
    );
    // Lazy images and viewport changes can change the bottom after rendering.
    const resize = new ResizeObserver(() => {
      if (!active || !body.clientHeight) return;
      if (pinned) body.scrollTop = body.scrollHeight;
      scheduleRead();
    });
    resize.observe(feed);
    resize.observe(body);
    document.addEventListener("visibilitychange", scheduleRead);
  }

  return {
    init,
    resetNavigation,
    art,
    displayedColor,
    get threadId() {
      return tid;
    },
    locate,
    async openThread(thread) {
      tid = thread;
      await setMode(true);
      if (active && tid === thread) {
        document.body.classList.remove("topic-list");
        goLatest();
      }
    },
    sidebar,
    notifyOthers,
    canSkipRefresh() {
      if (!active || !loaded || loaded !== tid || !state.feed.length || filter) return false;
      return (
        Date.now() - lastHeadRefresh < 59000 &&
        latestIds.has(current()?.latest.pid) &&
        !state.feed.some((n) => !n.floor_no)
      );
    },
    load,
    get active() {
      return active;
    },
  };
}
