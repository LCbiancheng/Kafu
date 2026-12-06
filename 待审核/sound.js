"use strict";
// MAIN world 由两个扩展共用，使用各自闭包，避免覆盖彼此的队列设置。
(() => {
  window.addEventListener("kefu:live", event => {
    const url = new URL(location.href);
    if (url.pathname.replace(/\/$/, "") !== "/admin/queue" ||
        url.searchParams.get("tab") !== "review" || event?.detail?.type !== "queue") return;
    window.postMessage({ grabAssistant: "queue-event-review", ticketId: event.detail.ticketId ?? null }, location.origin);
  });
})();
