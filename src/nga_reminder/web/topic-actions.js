"use strict";

function createTopicActions({ art, title, displayedColor, group, view, removed }) {
  const box = $("actionbox"),
    inside = $("inside"),
    commit = $("commit"),
    cancel = $("action-cancel"),
    close = box.querySelector(".square");
  const copy = "M9 9h12v12H9zM15 6V3H3v12h3",
    trash = "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
    tick = "m4 12 5 5 11-11";
  const svg = (path) => icon(path, "svg");
  close.append(svg("M6 6l12 12M6 18 18 6"));
  close.onclick = cancel.onclick = () => box.close();
  box.oncancel = (e) => {
    if (close.disabled) e.preventDefault();
  };

  function heading(name, path) {
    $("symbol").replaceChildren(svg(path));
    $("action-heading").textContent = name;
  }
  function summary(g, role) {
    const card = el("div", "origin"),
      src = el("div", "src"),
      info = el("div");
    src.innerHTML = art(g.artwork ?? g.tid % 5);
    info.append(
      el("b", "", title(g)),
      el("small", "", "TID " + g.tid + (role ? "　·　" + role : "")),
    );
    src.append(info);
    const line = el("div", "userline"),
      names = el("div");
    const members = [...g.members].sort(
      (a, b) => Number(b.id === g.owner_id) - Number(a.id === g.owner_id),
    );
    for (const s of members.slice(0, 3)) {
      const name = el("span", "", s.display_name),
        face = el("span", "small-face", Array.from(s.display_name)[0]);
      face.style.backgroundColor = displayedColor(s);
      name.prepend(face);
      names.append(name);
    }
    if (members.length > 3) names.append(el("span", "omit", "…"));
    line.append(names, el("strong", "", members.length + " 位用户"));
    card.append(src, line);
    return card;
  }

  async function open(g, del) {
    const base = "/api/threads/" + g.tid;
    const preview = del ? await api(base + "/delete-preview") : null;
    if (box.open || !document.body.classList.contains("chat-view")) return;
    box.classList.toggle("delete", del);
    heading(del ? "删除主题" : "复制订阅", del ? trash : copy);
    cancel.textContent = "取消";
    const code = "删除" + g.tid,
      label = el("label", "labelrow"),
      wrap = el("div", "tfield"),
      input = el("input"),
      feedback = el("div");
    label.htmlFor = input.id = "entry";
    feedback.id = "feedback";
    feedback.setAttribute("role", "status");
    input.autocomplete = "off";
    inside.replaceChildren(summary(g, del ? "" : "来源主题"));
    if (del) {
      const warn = el("div", "warn"),
        msg = el("div"),
        prompt = el("span");
      msg.append(
        el("b", "", "删除后无法恢复"),
        el("br"),
        "将移除本主题的 " +
          g.members.length +
          " 条订阅、" +
          preview.replies +
          " 条本地回复，以及相关通知记录和主题设置。",
      );
      warn.append(svg("M12 3 2 21h20ZM12 9v5m0 3v.1"), msg);
      inside.append(warn);
      prompt.append("请输入 ", el("code", "", code), " 以确认");
      label.append(prompt);
      input.placeholder = "输入上方完整确认文字";
    } else {
      label.textContent = "目标主题 ID";
      wrap.append(el("strong", "", "TID"));
      input.inputMode = "numeric";
      input.placeholder = "输入新主题的数字 ID";
    }
    const check = el("span");
    wrap.append(input, check);
    inside.append(label, wrap, feedback);
    if (!del) inside.append(el("p", "note", "本操作会将原主题中所有订阅用户复制到新主题中"));
    let payload;
    function error(text) {
      feedback.className = "bad";
      feedback.textContent = text;
      wrap.classList.add("bad");
    }
    function validate() {
      commit.disabled = true;
      payload = null;
      feedback.replaceChildren();
      feedback.className = "";
      wrap.classList.remove("bad");
      check.replaceChildren();
      const raw = input.value;
      if (del) {
        commit.replaceChildren(svg(trash), "确认删除");
        if (raw !== code) {
          if (raw && !code.startsWith(raw)) error("确认文字不匹配，请检查主题 ID。");
          return;
        }
        payload = { confirmation: raw, ids: g.members.map((s) => s.id), replies: preview.replies };
      } else {
        commit.replaceChildren(svg(copy), "复制订阅");
        const target = Number(raw);
        if (!raw) return;
        if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(target))
          return error("请输入有效的数字主题 ID。");
        if (target === g.tid) return error("目标与来源相同，请换一个主题 ID。");
        const dest = group(target),
          existing = dest?.members ?? [],
          uids = new Set(g.members.map((s) => s.author_uid));
        const dup = existing.filter((s) => uids.has(s.author_uid)),
          n = g.members.length - dup.length;
        if (dest) {
          const note = el("div", "merge-note");
          note.append(
            el("b", "", "已订阅目标主题「" + title(dest) + "」"),
            n
              ? "确认后将新增 " + n + " 位用户，跳过 " + dup.length + " 位已订阅用户。"
              : "全部 " + dup.length + " 位用户均已订阅，无需复制。",
          );
          if (n && dup.length)
            note.append(
              el(
                "small",
                "",
                dup
                  .slice(0, 3)
                  .map((s) => s.display_name)
                  .join("、") +
                  (dup.length > 3 ? "等" : "") +
                  " 的现有订阅设置保持不变。",
              ),
            );
          feedback.append(note);
        } else {
          feedback.className = "good";
          feedback.textContent = "将新建主题会话，添加 " + n + " 位用户。";
        }
        if (!n) return;
        check.append(svg(tick));
        commit.replaceChildren(svg(copy), "复制 " + n + " 位用户");
        payload = {
          target,
          existing: existing.map((s) => s.id),
          colors: Object.fromEntries(g.members.map((s) => [s.id, displayedColor(s)])),
        };
      }
      commit.disabled = false;
    }
    input.oninput = validate;
    commit.onclick = async () => {
      if (!payload || commit.disabled) return;
      input.disabled = close.disabled = cancel.disabled = commit.disabled = true;
      commit.textContent = del ? "正在删除…" : "正在校验并复制…";
      try {
        const result = await post(base + (del ? "/delete" : "/copy"), payload);
        await loadSubs();
        box.close();
        if (del) {
          removed(g.tid);
          toast("已删除「" + title(g) + "」及其 " + result.deleted + " 条订阅", "ok");
        } else {
          const id = payload.target;
          if (!group(id)) await loadSubs();
          const message = "复制成功，新增 " + result.added + " 位用户" +
            (result.skipped ? "，跳过 " + result.skipped + " 位已订阅用户" : "");
          if (group(id)) {
            view(id);
            toast(message + offlineNotice(), "ok");
          } else {
            toast(message + "。列表暂未刷新，请稍后查看主题 " + id, "bad");
          }
        }
      } catch (e) {
        validate();
        commit.disabled = del;
        error(e.message);
      } finally {
        input.disabled = close.disabled = cancel.disabled = false;
      }
    };
    validate();
    box.showModal();
    input.focus();
  }
  return {
    entries: (g) => [
      ["复制订阅", copy, () => open(g, false)],
      null,
      ["删除主题", trash, () => open(g, true), false, "destructive"],
    ],
  };
}
