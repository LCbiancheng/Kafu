"use strict";
globalThis.grabAssistantCreateQueuePolling = function ({ lifecycle, refresh, endpoint, changed, intervalMs }) {
  const { setTimeout, clearTimeout, setInterval, clearInterval } = lifecycle;
  let port = null, ready = false, fallback = null, reconnect = null, retryMs = 1000;
  let lastWakeAt = null, disposed = false, detach = () => {};
  function status() {
    return { mode: disposed || !endpoint() ? "inactive" : ready ? "background" : "page-fallback", lastWakeAt };
  }
  function startFallback() {
    if (fallback != null || disposed || !endpoint()) return;
    fallback = setInterval(() => { lastWakeAt = Date.now(); void refresh(); }, intervalMs);
  }
  function stopFallback() { clearInterval(fallback); fallback = null; }
  function disconnect() {
    const old = port;
    port = null; ready = false;
    try { detach(); } catch {}
    detach = () => {};
    try { old?.disconnect(); } catch {}
  }
  function retry() {
    if (!lifecycle.alive() || disposed || !endpoint()) return;
    startFallback();
    if (reconnect != null) return;
    reconnect = setTimeout(() => { reconnect = null; update(); }, retryMs);
    retryMs = Math.min(30000, retryMs * 2);
  }
  function update() {
    if (disposed || !lifecycle.alive()) return;
    if (!endpoint()) {
      clearTimeout(reconnect); reconnect = null;
      stopFallback(); disconnect();
      return;
    }
    if (port) return;
    startFallback();
    // 保留原网页时钟作为连接不可用时的降级路径，不与后台时钟同时轮询。
    if (typeof chrome.runtime.connect !== "function") return;
    try {
      const current = chrome.runtime.connect({ name: "queue-poll" });
      port = current;
      const removeMessage = lifecycle.subscribe(current.onMessage, message => {
        if (port !== current) return;
        if (!endpoint()) { update(); return; }
        if (message?.type === "queue-poll-ready") {
          ready = true; retryMs = 1000;
          clearTimeout(reconnect); reconnect = null;
          stopFallback();
          changed();
        } else if (message?.type === "queue-poll-tick") {
          lastWakeAt = Date.now();
          void refresh();
        }
      });
      const removeDisconnect = lifecycle.subscribe(current.onDisconnect, () => {
        if (port !== current) return;
        disconnect(); retry(); changed();
      });
      detach = () => { removeMessage(); removeDisconnect(); };
    } catch { disconnect(); retry(); }
  }
  function queried() {
    if (!port || !lifecycle.alive()) return;
    try { port.postMessage({ type: "queue-query-started" }); }
    catch { disconnect(); retry(); }
  }
  // 冷却期间让后台时钟一起暂停；时钟自身也会在 tick 时再次核对。
  function notifyCooldown(until) {
    if (!port || !lifecycle.alive() || !Number.isFinite(until)) return;
    try { port.postMessage({ type: "queue-cooldown", until }); }
    catch { disconnect(); retry(); }
  }
  lifecycle.onStop(() => {
    disposed = true;
    clearTimeout(reconnect); reconnect = null;
    stopFallback(); disconnect();
  });
  return { update, queried, notifyCooldown, status };
};
