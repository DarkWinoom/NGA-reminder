// All reading surfaces use the same dwell and visibility rules. A drawer
// takes priority over the conversation or list behind it.
function createReceipts() {
  let timer,
    busy = false;
  const feed = $("main-body"),
    drawer = $("drawer-body");
  function tag(node, item) {
    node.dataset.pid = item.pid;
    node.dataset.tid = item.tid;
    if (!item.read_at) node.dataset.unread = "true";
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }
  async function flush() {
    if (busy || document.hidden) return;
    const inDrawer = $("drawer").open;
    if (
      !inDrawer &&
      document.querySelector(
        "dialog[open],.modal-root:not([hidden]),#guide:not([hidden]),.reading-menu",
      )
    )
      return;
    const surface = inDrawer ? drawer : feed;
    if (!surface.clientHeight || getComputedStyle(surface).visibility === "hidden") return;
    const bounds = surface.getBoundingClientRect();
    const byThread = new Map();
    for (const node of surface.querySelectorAll("[data-unread]")) {
      if (!inDrawer && !conversations.active && !inbox.autoRead(Number(node.dataset.pid))) continue;
      const r = node.getBoundingClientRect();
      if (
        !r.height ||
        Math.min(r.bottom, bounds.bottom) - Math.max(r.top, bounds.top) < Math.min(48, r.height / 2)
      )
        continue;
      const key = node.dataset.tid;
      if (!byThread.has(key)) byThread.set(key, []);
      byThread.get(key).push(Number(node.dataset.pid));
    }
    if (!byThread.size) return;
    busy = true;
    try {
      for (const [tid, pids] of byThread) {
        await post("/api/threads/" + tid + "/read", { pids });
        for (const n of state.feed) {
          if (String(n.tid) === tid && pids.includes(n.pid)) n.read_at = true;
        }
        for (const node of document.querySelectorAll("[data-unread]")) {
          if (node.dataset.tid === tid && pids.includes(Number(node.dataset.pid)))
            delete node.dataset.unread;
        }
      }
      await loadSubs();
      schedule();
    } catch {
      // The next scroll or refresh retries without a tight error loop.
    } finally {
      busy = false;
    }
  }
  for (const surface of [feed, drawer])
    surface.addEventListener("scroll", schedule, { passive: true });
  new MutationObserver(schedule).observe($("feed"), { childList: true });
  document.addEventListener("visibilitychange", schedule);
  document.addEventListener("close", schedule, true);
  window.addEventListener("resize", schedule);
  return { tag, schedule };
}

function readingMenu(x, y, entries) {
  document.querySelector(".reading-menu")?.hidePopover();
  const menu = el("div", "reading-menu");
  menu.popover = "auto";
  for (const entry of entries) {
    if (!entry) {
      menu.append(el("hr"));
      continue;
    }
    const [text, path, run, disabled, style] = entry;
    const b = el("button", style, text);
    b.prepend(icon(path));
    b.disabled = !!disabled;
    b.onclick = async () => {
      menu.hidePopover();
      try {
        await run();
      } catch (e) {
        toast(e.message, "bad");
      }
    };
    menu.append(b);
  }
  const dismiss = () => menu.hidePopover();
  menu.ontoggle = () => {
    if (menu.matches(":popover-open")) return;
    menu.remove();
    window.removeEventListener("resize", dismiss);
    document.removeEventListener("scroll", dismiss, true);
    receipts.schedule();
  };
  document.body.append(menu);
  menu.showPopover();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 10)) + "px";
  menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 10)) + "px";
  menu.querySelector("button")?.focus({ preventScroll: true });
  window.addEventListener("resize", dismiss);
  document.addEventListener("scroll", dismiss, true);
}
