"use strict";
(() => {
  // 原始事件留档：queue 事件到底带不带工单 ID，靠这份数据判定（只留最近 40 条）。
  const RAW = (window.__grabAssistantLiveRaw = window.__grabAssistantLiveRaw || []);
  // MAIN 直发：收到队列事件后，不等 ISOLATED 派发（省 ~47ms postMessage 往返），
  // 直接查最新单 ID + 读预解题 + 打 /claim。只打 /claim：
  //   · MANUAL_REVIEW（0-lag「挽风」直提单）→ 200 直接赢；
  //   · PENDING_REVIEW → 400「工单已经结束」免费，交给 ISOLATED 风暴走 /review。
  // 新鲜度检查（8 秒内创建）防止误接「别人做过、后来放开」的老单。
  // 失败静默，绝不影响页面；撞 429/503 通知 ISOLATED 全局暂停。
  const WARM_POOL_KEY = "grab-assistant-warm-pool-v1";
  const directClaim = async () => {
    try {
      // 先读 ISOLATED 每 50ms 镜像的预热缓存：命中就省掉一次 35ms 反查。
      let item = null;
      try {
        const c = JSON.parse(localStorage.getItem("grab-assistant-prewarm-cache-v1") || "null");
        if (c && /^[1-9]\d{0,15}$/.test(String(c.id)) && Number.isFinite(c.at) && Number.isFinite(c.createdAt) &&
            Date.now() - c.at < 400 && Date.now() - c.createdAt < 8000) {
          item = { id: String(c.id), createdAt: new Date(c.createdAt).toISOString() };
        }
      } catch { item = null; }
      if (!item) {
        const res = await fetch("/api/admin/tickets?limit=1", {
          credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
        if (!res.ok) return;
        const data = await res.json();
        item = (data && (data.items || data.data || data.tickets || []))[0] || null;
      }
      if (!item) return;
      const id = String(item.id ?? "");
      if (!/^[1-9]\d{0,15}$/.test(id)) return;
      const created = Date.parse(String(item.createdAt || ""));
      if (!Number.isFinite(created) || Date.now() - created > 8000) return;
      let warm = null;
      try {
        const pool = JSON.parse(localStorage.getItem(WARM_POOL_KEY) || "[]");
        warm = (Array.isArray(pool) ? pool : []).find(v => v && typeof v.id === "string" && v.id &&
          typeof v.answer === "string" && v.answer && Number.isFinite(v.at) && Date.now() - v.at <= 55000) || null;
      } catch { warm = null; }
      const body = warm ? { captchaId: warm.id, captchaAnswer: warm.answer } : {};
      const r = await fetch("/api/admin/tickets/" + id + "/claim", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body)
      });
      if (r.status === 200) {
        if (warm?.id) {
          try {
            const pool = JSON.parse(localStorage.getItem(WARM_POOL_KEY) || "[]");
            localStorage.setItem(WARM_POOL_KEY, JSON.stringify((Array.isArray(pool) ? pool : []).filter(v => v.id !== warm.id)));
          } catch {}
        }
        const ticketNo = String(item.ticketNo || item.no || ("ID" + id));
        window.postMessage({ grabAssistant: "direct-claim-ok", ticketId: id, ticketNo }, location.origin);
      } else if (r.status === 429 || r.status === 503) {
        window.postMessage({ grabAssistant: "direct-claim-429" }, location.origin);
      }
    } catch { /* 静默，绝不影响页面 */ }
  };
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
      void directClaim();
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
