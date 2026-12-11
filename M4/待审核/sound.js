"use strict";
(() => {
  // 原始事件留档：queue 事件到底带不带工单 ID，靠这份数据判定（只留最近 40 条）。
  const RAW = (window.__grabAssistantLiveRaw = window.__grabAssistantLiveRaw || []);
  const onLive = event => {
    try {
      const d = event?.detail || {};
      RAW.push({ at: Date.now(), type: String(d.type || ""), keys: Object.keys(d).join(","),
        json: JSON.stringify(d).slice(0, 400) });
      if (RAW.length > 40) RAW.shift();
    } catch { /* 留档失败不影响主流程 */ }
    const url = new URL(location.href);
    if (url.pathname.replace(/\/$/, "") !== "/admin/queue" || url.searchParams.get("tab") !== "check") return;
    const detail = event?.detail || {};
    if (detail.type === "queue") {
      window.postMessage({ grabAssistant: "queue-event-check", ticketId: detail.ticketId ?? null }, location.origin);
      return;
    }
    // 其它实时事件（ticket / message / typing ...）带工单ID：只上报线索，不触发查单。
    // 新单进入队列前往往先有这类事件，用它可以比 queue 事件更早知道是哪个工单。
    if (detail.ticketId != null) {
      window.postMessage({ grabAssistant: "live-signal-check", kind: String(detail.type || ""),
        ticketId: detail.ticketId, author: detail.author ?? null }, location.origin);
    }
  };
  window.addEventListener("kefu:live", onLive);
  function stop() {
    window.removeEventListener("kefu:live", onLive);
    window.removeEventListener("grab-assistant-stop-check", stop);
  }
  window.addEventListener("grab-assistant-stop-check", stop);
})();
