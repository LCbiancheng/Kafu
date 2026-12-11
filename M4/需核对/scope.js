"use strict";
globalThis.grabAssistantQueue = {"tab": "check", "version": "4.5.14", "label": "需核对助手", "color": "#235dc5", "url": "https://kefu.ttzzaaww.shop/admin/queue?tab=check"};
globalThis.grabAssistantMatchesQueue = function (url = location.href) {
  try { const value = new URL(url); return value.origin === "https://kefu.ttzzaaww.shop" &&
    value.pathname.replace(/\/$/, "") === "/admin/queue" &&
    value.searchParams.get("tab") === globalThis.grabAssistantQueue.tab; } catch { return false; }
};
