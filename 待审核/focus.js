"use strict";

// 隔离世界：把 MAIN world 的切前台请求转给后台
(() => {
  let port = null;
  let lastSentAt = 0;

  function ensurePort() {
    if (port) return port;
    try {
      port = chrome.runtime.connect({ name: "focus" });
      port.onDisconnect.addListener(() => { port = null; });
    } catch {
      port = null;
    }
    return port;
  }

  function send(message) {
    if (!globalThis.grabAssistantMatchesQueue()) return;
    const current = ensurePort();
    if (current) {
      try {
        current.postMessage(message);
        return;
      } catch {
        port = null;
      }
    }
    try {
      chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
    } catch {
      /* 扩展上下文失效时忽略 */
    }
  }

  // 长连接 + 心跳，让后台 service worker 保持唤醒，减少冷启动延迟
  if (globalThis.grabAssistantMatchesQueue()) ensurePort();
  setInterval(() => send({ action: "ping" }), 25000);

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.grabAssistant !== "focus-tab-review") return;
    const now = Date.now();
    if (now - lastSentAt < 1500) return;
    lastSentAt = now;
    send({ action: "focusTab" });
  });
})();
