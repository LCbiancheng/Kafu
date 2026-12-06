"use strict";
(() => {
  window.addEventListener("kefu:live", event => {
    const url = new URL(location.href);
    if (url.pathname.replace(/\/$/, "") !== "/admin/queue" || url.searchParams.get("tab") !== "check" || event?.detail?.type !== "queue") return;
    window.postMessage({ grabAssistant: "queue-event-check", ticketId: event.detail.ticketId ?? null }, location.origin);
  });
})();
