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
  let active = false,
    tid = null,
    loaded = null,
    groups = new Map();
  // Keep three pages around the viewport. The latest IDs are independent of
  // this window so a refresh while reading history cannot replay old alerts.
  const windowSize = 3 * FEED_PAGE;
  let latestIds = new Set(),
    newer = false,
    pinned = false,
    readTimer,
    reading = false,
    signature = "";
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
    if (!browserNotifyReady() || !loaded) return;
    const previous = new Map(state.subs.map((s) => [s.id, s]));
    const updates = subs.filter((s) => {
      const old = previous.get(s.id);
      return (
        s.tid !== loaded &&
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

  function layout() {
    document.body.classList.toggle("chat-view", active);
    $("subs").hidden = active;
    $("topics").hidden = !active;
    $("feed-count").hidden = active;
    $("thread-foot").hidden = !active;
    $("thread-back").hidden = !active;
    document.querySelector(".sidebar-head h2").textContent = active ? "主题会话" : "订阅";
    $("mode-chat").setAttribute("aria-pressed", active);
    $("mode-list").setAttribute("aria-pressed", !active);
    if (!active) {
      for (const id of ["thread-owner", "thread-settings", "thread-link", "earlier", "jump-new"])
        $(id).hidden = true;
    }
  }

  async function setMode(value) {
    if (active === value) return;
    closeAllMenus();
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
    document.body.classList.toggle("topic-list", active && narrow.matches);
    layout();
    if (active) {
      subsSignature = null;
      if (!(await loadSubs())) return;
    } else {
      renderSubs();
      paintFeedMeta();
    }
    if (value === active) await loadFeedHead(true);
  }

  function sidebar() {
    groups = groupSubs();
    const sorted = [...groups.values()].sort(
      (a, b) => b.latest.ts - a.latest.ts || b.latest.pid - a.latest.pid,
    );
    if (!current()) {
      tid = sorted[0]?.tid ?? null;
      if (loaded && loaded !== tid) {
        state.feedRevision++;
        state.feedLoading = false;
        state.feed = [];
        feed.replaceChildren();
      }
    }
    if (!tid) document.body.classList.add("topic-list");
    $("subs-empty").hidden = !!tid;
    const nav = $("topics");
    nav.replaceChildren();
    for (const g of sorted) {
      const latest = g.latest;
      const row = el("button", "topic-row");
      row.setAttribute("aria-pressed", g.tid === tid);
      row.innerHTML = art(g.artwork ?? g.tid % 5);
      const info = el("div", "topic-info");
      const preview = latest.pid
        ? latest.display_name + "：" + (latest.preview || "[引用]")
        : "暂无回复";
      info.append(el("b", "", title(g)), el("span", "", preview));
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
      row.append(info, time);
      row.title = title(g);
      row.onclick = () => {
        document.body.classList.remove("topic-list");
        if (tid === g.tid && loaded === tid) {
          goLatest();
          return;
        }
        tid = g.tid;
        sidebar();
        loadFeedHead(true);
      };
      nav.append(row);
    }
    header();
  }

  function header() {
    const group = current();
    $("feed-title").textContent = group ? title(group) : "主题会话";
    $("feed-title").title = group ? title(group) : "";
    $("feed-sub").textContent = group ? "已订阅 " + group.members.length + " 位用户" : "";
    $("feed-more").hidden = true;
    $("feed-empty").hidden = !!state.feed.length || state.feedLoading;
    $("earlier").hidden = !state.feedHasMore || !state.feed.length;
    $("earlier").disabled = state.feedLoading;
    for (const id of ["thread-owner", "thread-settings", "thread-link"]) $(id).hidden = !group;
    if (!group) return;
    const owner = group.members.find((s) => s.id === group.owner_id);
    $("thread-owner").textContent = owner ? "题主 · " + owner.display_name : "选择题主";
    $("thread-link").href = "https://bbs.nga.cn/read.php?tid=" + tid;
  }

  function goLatest() {
    if (newer || state.feedLoading) return load("open");
    pinned = true;
    body.scrollTop = body.scrollHeight;
    jump.hidden = true;
    scheduleRead();
  }

  async function load(action) {
    if (!active) return;
    if (loaded !== tid) action = "open";
    if (action !== "open" && state.feedLoading) return;
    const older = action === "older";
    const forward = action === "newer";
    const opening = action === "open";
    if ((older && !state.feedHasMore) || (forward && !newer)) return;
    const revision = ++state.feedRevision;
    if (opening) {
      loaded = tid;
      latestIds.clear();
      signature = "";
      state.feed = [];
      state.feedHasMore = false;
      newer = false;
      pinned = true;
      feed.replaceChildren();
      jump.hidden = true;
    }
    state.feedLoading = !!tid;
    header();
    if (!tid) return;
    const params = new URLSearchParams({tid, limit: FEED_PAGE + 1});
    if (older) params.set("before", state.feed.at(-1).cursor);
    if (forward) params.set("after", state.feed[0].cursor);
    try {
      const result = await api("/api/notifications?" + params);
      if (revision !== state.feedRevision) return;
      const more = result.length > FEED_PAGE;
      const page = forward ? result.slice(-FEED_PAGE) : result.slice(0, FEED_PAGE);
      let bottom = opening;
      if (older) {
        const combined = state.feed.concat(page);
        newer ||= combined.length > windowSize;
        state.feed = combined.slice(-windowSize);
        state.feedHasMore = more;
      } else if (forward) {
        const combined = page.concat(state.feed);
        state.feedHasMore ||= combined.length > windowSize;
        state.feed = combined.slice(0, windowSize);
        newer = more;
      } else {
        const arrived = opening ? [] : page.filter(n => !latestIds.has(n.pid));
        latestIds = new Set(page.map(n => n.pid));
        if (arrived.length) {
          bottom = true;
          maybeBrowserNotify(arrived);
        }
        if (bottom || !more) {
          state.feed = page;
          state.feedHasMore = more;
          newer = false;
        } else if (!newer) {
          // Refresh metadata without discarding already loaded history.
          state.feed = page.concat(state.feed.slice(FEED_PAGE));
        }
      }
      messages(bottom);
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

  async function save(group, fields) {
    panel.close();
    try {
      await api("/api/threads/" + group.tid, { method: "PATCH", body: JSON.stringify(fields) });
      await loadSubs();
      if (active && tid === group.tid && loaded === tid) messages(false);
    } catch (err) {
      toast(err.message, "bad");
    }
  }

  function settings(owners) {
    const g = current();
    if (!g) return;
    const box = $("thread-options");
    box.replaceChildren();
    $("thread-heading").textContent = owners ? "选择题主" : "管理主题和订阅";
    if (owners) {
      box.append(el("p", "", "仅影响本帖布局。题主的回复显示在右侧。"));
      for (const s of [...g.members, null]) {
        const b = el("button", "owner-choice", s ? s.display_name : "不设题主");
        if (s) b.prepend(avatar(s.display_name, s.color || colors[s.id % colors.length]));
        if ((s?.id ?? null) === (g.owner_id ?? null)) b.append(icon(ICON_OK));
        b.onclick = () => save(g, { owner_id: s?.id ?? null });
        box.append(b);
      }
    } else {
      const label = el("input", "thread-label");
      label.value = g.label || "";
      label.placeholder = g.title || "主题 " + tid;
      label.maxLength = 80;
      label.setAttribute("aria-label", "主题别名");
      const choices = el("div", "art-choices");
      let chosen = g.artwork ?? tid % 5;
      for (let i = 0; i < 5; i++) {
        const b = el("button");
        b.innerHTML = art(i);
        b.setAttribute("aria-label", "主题图标 " + (i + 1));
        b.setAttribute("aria-pressed", chosen === i);
        b.onclick = () => {
          chosen = i;
          for (const child of choices.children) child.setAttribute("aria-pressed", child === b);
        };
        choices.append(b);
      }
      const submit = el("button", "primary", "保存主题设置");
      submit.onclick = () => save(g, { label: label.value.trim(), artwork: chosen });
      box.append(el("b", "", "主题别名"), label, choices, submit, el("p", "", "本帖订阅"));
      for (const s of g.members) {
        const line = el("div", "manage-user");
        line.append(el("strong", "", s.display_name));
        for (const [text, run] of [
          ["楼层", openDrawer],
          ["编辑", openAddModal],
          [s.enabled ? "暂停" : "恢复", toggleEnabled],
          ["删除", deleteSub],
        ]) {
          const b = el("button", "", text);
          b.onclick = () => {
            panel.close();
            run(s);
          };
          line.append(b);
        }
        box.append(line);
      }
    }
    panel.showModal();
  }

  function message(n, date) {
    const sub = current().members.find((s) => s.id === n.subscription_id);
    const name = sub?.display_name || n.author_name || "UID " + n.author_uid;
    const mine = n.subscription_id === current().owner_id;
    const row = el("article", mine ? "chat-msg mine" : "chat-msg");
    row.dataset.pid = n.pid;
    if (!n.read_at) row.dataset.unread = "true";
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
    appendContent(bubble, n.content || "");
    if (n.quote_text) bubble.prepend(el("blockquote", "", n.quote_text));
    const main = el("div", "chat-main");
    main.append(meta, bubble);
    row.append(avatar(name, sub?.color || colors[n.subscription_id % colors.length]), main);
    return row;
  }

  function nearBottom() {
    return body.scrollHeight - body.scrollTop - body.clientHeight < 45;
  }

  function messages(bottom) {
    const key = JSON.stringify([
      tid,
      current()?.owner_id,
      current()?.members.map((s) => [s.display_name, s.color]),
      state.feed.map((n) => [
        n.pid,
        n.floor_no,
        n.content,
        n.quote_text,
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
    const fragment = document.createDocumentFragment();
    let day = "";
    for (const n of [...state.feed].reverse()) {
      const d = n.ts ? new Date(n.ts * 1000) : new Date(n.created_at);
      if (day !== d.toDateString()) {
        day = d.toDateString();
        fragment.append(
          el(
            "div",
            "chat-day",
            day === new Date().toDateString() ? "今天" : d.toLocaleDateString("zh-CN"),
          ),
        );
      }
      fragment.append(message(n, d));
    }
    feed.replaceChildren(fragment);
    pinned = follow;
    if (follow) body.scrollTop = body.scrollHeight;
    else if (anchor) {
      const same = feed.querySelector('[data-pid="' + anchor.dataset.pid + '"]');
      if (same) body.scrollTop += same.getBoundingClientRect().top - offset;
    }
    jump.hidden = !newer && nearBottom();
    scheduleRead();
  }

  function scheduleRead() {
    if (!active) return;
    clearTimeout(readTimer);
    readTimer = setTimeout(readVisible, 350);
  }

  async function readVisible() {
    if (
      !active ||
      !tid ||
      loaded !== tid ||
      reading ||
      document.hidden ||
      !body.clientHeight ||
      document.querySelector(
        "dialog[open],.modal-root:not([hidden]),#guide:not([hidden]),#drawer:not([hidden])",
      )
    )
      return;
    const bounds = body.getBoundingClientRect();
    const nodes = [...feed.querySelectorAll("[data-unread]")]
      .filter((node) => {
        const r = node.getBoundingClientRect();
        return (
          Math.min(r.bottom, bounds.bottom) - Math.max(r.top, bounds.top) >=
          Math.min(40, r.height / 2)
        );
      })
      .slice(0, 200);
    if (!nodes.length) return;
    const target = tid;
    const pids = nodes.map((node) => Number(node.dataset.pid));
    reading = true;
    try {
      await post("/api/threads/" + target + "/read", { pids });
      if (!active || tid !== target) {
        scheduleRead();
        return;
      }
      for (const node of nodes) delete node.dataset.unread;
      for (const n of state.feed) {
        if (n.read_at || !pids.includes(n.pid)) continue;
        n.read_at = true;
        const s = state.subs.find((s) => s.id === n.subscription_id);
        if (s?.unread) s.unread--;
      }
      sidebar();
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      reading = false;
    }
  }

  function init() {
    try {
      active = localStorage.getItem("nga-view") === "chat";
    } catch {}
    document.body.classList.toggle("topic-list", active && narrow.matches);
    layout();
    for (const b of document.querySelectorAll(".mode-tabs button"))
      b.prepend(icon(icons[b.dataset.i]));
    $("mode-chat").onclick = () => setMode(true);
    $("mode-list").onclick = () => setMode(false);
    $("mode-help").onclick = help;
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
    $("thread-back").onclick = () => document.body.classList.add("topic-list");
    $("thread-settings").append(icon("M4 7h16M4 17h16M9 4v6m6 4v6"));
    $("thread-settings").onclick = () => settings(false);
    $("thread-owner").onclick = () => settings(true);
    $("earlier").onclick = () => load("older");
    jump.textContent = "↓ 回到最新";
    jump.onclick = goLatest;
    body.addEventListener("scroll", () => {
      if (!active || !body.clientHeight || !state.feed.length) return;
      pinned = !newer && nearBottom();
      jump.hidden = pinned;
      scheduleRead();
      if (state.feedLoading || body.scrollHeight <= body.clientHeight) return;
      if (body.scrollTop < 100 && state.feedHasMore) load("older");
      else if (newer && body.scrollHeight - body.clientHeight - body.scrollTop < 100) load("newer");
    }, {passive:true});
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
    sidebar,
    notifyOthers,
    load,
    get active() {
      return active;
    },
  };
}
