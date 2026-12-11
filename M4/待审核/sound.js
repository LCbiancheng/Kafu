"use strict";
(() => {
  const onLive = event => {
    const url = new URL(location.href);
    if (url.pathname.replace(/\/$/, "") !== "/admin/queue" || url.searchParams.get("tab") !== "review") return;
    const detail = event?.detail || {};
    if (detail.type === "queue") {
      window.postMessage({ grabAssistant: "queue-event-review", ticketId: detail.ticketId ?? null }, location.origin);
      return;
    }
    // 其它实时事件（ticket / message / typing ...）带工单ID：只上报线索，不触发查单。
    // 新单进入队列前往往先有这类事件，用它可以比 queue 事件更早知道是哪个工单。
    if (detail.ticketId != null) {
      window.postMessage({ grabAssistant: "live-signal-review", kind: String(detail.type || ""),
        ticketId: detail.ticketId, author: detail.author ?? null }, location.origin);
    }
  };
  window.addEventListener("kefu:live", onLive);
  // 原生confirm不在DOM内。只确认本插件当前同步点击的「通过并接单」及截图中的完整文案。
  // 普通手动点击、其他按钮/队列/提示均交给浏览器原来的confirm。
  const marker = "data-grab-assistant-review-claim";
  const expected = "该工单的买家还没有上传任何截图，确定直接审核通过并接单吗？接单后工单归你处理。".normalize("NFKC");
  const originalConfirm = window.confirm;
  let claim = null;
  function reviewQueue() {
    const url = new URL(location.href);
    return url.pathname.replace(/\/$/, "") === "/admin/queue" && url.searchParams.get("tab") === "review";
  }
  const onClick = event => {
    const button = event.target?.closest?.("button");
    if (!reviewQueue() || !button || button.textContent.trim() !== "通过并接单" ||
        button.matches(':disabled, [aria-disabled="true"]') || !button.getClientRects().length) return;
    const ticketNo = button.getAttribute(marker);
    if (!ticketNo || ticketNo.length > 80) return;
    const context = { button, ticketNo };
    claim = context;
    queueMicrotask(() => { if (claim === context) claim = null; });
  };
  window.addEventListener("click", onClick, true);
  let stopped = false;
  const wrappedConfirm = function(message) {
    if (stopped) return Reflect.apply(originalConfirm, this, arguments);
    const context = claim;
    claim = null;
    // 不对未知提示调用String，避免改变原生confirm的参数转换行为。
    if (context && typeof message === "string" && reviewQueue() &&
        context.button.isConnected && context.button.getAttribute(marker) === context.ticketNo &&
        context.button.textContent.trim() === "通过并接单" &&
        message.normalize("NFKC").replace(/\s+/g, "") === expected) {
      document.dispatchEvent(new CustomEvent("grab-assistant-review-confirmed", { detail: context.ticketNo }));
      return true;
    }
    return Reflect.apply(originalConfirm, this, arguments);
  };

  window.confirm = wrappedConfirm;
  function stop() {
    stopped = true; claim = null;
    window.removeEventListener("kefu:live", onLive);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("grab-assistant-stop-review", stop);
    if (window.confirm === wrappedConfirm) window.confirm = originalConfirm;
  }
  window.addEventListener("grab-assistant-stop-review", stop);
})();
