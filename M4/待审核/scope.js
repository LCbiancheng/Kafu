"use strict";
globalThis.grabAssistantQueue = {"tab": "review", "version": "4.5.14", "label": "待审核助手", "color": "#bd570e", "url": "https://kefu.ttzzaaww.shop/admin/queue?tab=review"};
globalThis.grabAssistantMatchesQueue = function (url = location.href) {
  try { const value = new URL(url); return value.origin === "https://kefu.ttzzaaww.shop" &&
    value.pathname.replace(/\/$/, "") === "/admin/queue" &&
    value.searchParams.get("tab") === globalThis.grabAssistantQueue.tab; } catch { return false; }
};
