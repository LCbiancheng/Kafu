"use strict";

// 只为队列开始监控后出现的最新工单打开验证。验证由用户完成。
(() => {
  const MAX_AGE_MS = 120_000;
  const POLL_MS = 4000;
  const RETRY_MS = 400;
  const FETCH_RETRIES = 5;
  const DOM_WAIT_MS = 8000;
  const ROW_SELECTOR = ".flex.cursor-pointer.items-start.gap-3";
  const NUMBER_SELECTOR = ".font-mono.text-xs";
  const TIME_FIELDS = [
    "enqueuedAt", "enqueueAt", "enterAt", "enteredAt", "queueAt", "queuedAt",
    "enqueued_at", "entered_at", "queued_at", "enterTime", "enteredTime",
    "queueTime", "queuedTime", "pushAt", "pushTime", "arriveAt", "arrivedAt",
    "createdAt", "createAt", "createTime", "created_at", "created_time",
    "createdTime", "create_time", "createDate", "createdDate", "insertAt"
  ];
  const WAIT_MS_FIELDS = ["waitMs", "waitingMs", "waitMilliseconds", "elapsedMs"];
  const WAIT_SEC_FIELDS = [
    "waitSeconds", "waitingSeconds", "waitedSeconds", "waitSec",
    "waitingSec", "elapsedSeconds", "elapsedSec", "pendingSeconds"
  ];

  let current = null;
  let checking = false;
  let refreshQueued = false;

  function queueEndpoint() {
    const url = new URL(location.href);
    if (url.pathname.replace(/\/$/, "") !== "/admin/queue") return null;
    const tab = url.searchParams.get("tab");
    if (!tab) return null;
    const query = new URLSearchParams({ tab });
    const cat = url.searchParams.get("cat");
    if (cat) query.set("cat", cat);
    return "/api/admin/queue?" + query;
  }

  async function fetchQueue(endpoint) {
    const requestedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(POLL_MS)
      });
      if (!response.ok) return null;
      const receivedAt = Date.now();
      const data = await response.json();
      return Array.isArray(data?.items) ? { items: data.items, requestedAt, receivedAt } : null;
    } catch {
      return null;
    }
  }

  function fieldText(value) {
    if (typeof value === "string") return value.trim();
    return Number.isSafeInteger(value) ? String(value) : "";
  }

  function ticketNumber(item) {
    return fieldText(item?.ticketNo ?? item?.no ?? item?.number ?? item?.code);
  }

  function itemId(item) {
    return fieldText(item?.id ?? item?.ticketId) || ticketNumber(item);
  }

  function nonNegativeNumber(value) {
    if (typeof value !== "number" &&
        !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) return NaN;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : NaN;
  }

  function enteredAt(item, snapshot) {
    for (const field of TIME_FIELDS) {
      const value = item[field];
      const timestamp = nonNegativeNumber(value);
      const ms = Number.isFinite(timestamp)
        ? timestamp * (timestamp < 1e12 ? 1000 : 1)
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)
          ? Date.parse(value)
          : NaN;
      if (ms > 0 && ms <= snapshot.receivedAt) return ms;
    }

    for (const field of WAIT_MS_FIELDS) {
      const wait = nonNegativeNumber(item[field]);
      if (Number.isFinite(wait)) return snapshot.requestedAt - wait;
    }

    for (const field of WAIT_SEC_FIELDS) {
      const wait = nonNegativeNumber(item[field]);
      // 整秒等待时长可能向下取整，用较早的一端判断是否晚于启动基线。
      if (Number.isFinite(wait)) return snapshot.requestedAt - (wait + 1) * 1000;
    }
    return null;
  }

  function updatePending(state, snapshot) {
    const previousCutoff = Math.max(state.latestAt, snapshot.receivedAt - MAX_AGE_MS);
    const newItems = [];
    const byId = new Map();
    for (const item of snapshot.items) {
      const id = itemId(item);
      if (id) byId.set(id, item);
      if (state.seen.has(id)) continue;
      if (id) state.seen.add(id);
      if (item && item.assignedAdminId == null) newItems.push({ id, item });
    }

    if (state.latestAt === null) {
      state.latestAt = snapshot.receivedAt;
      return;
    }

    if (state.pending) {
      const item = byId.get(state.pending.id);
      if (!item || item.assignedAdminId != null || ticketNumber(item) !== state.pending.number) {
        state.pending = null;
      }
    }

    let newest = null;
    let uncertain = false;
    let tied = false;
    for (const { id, item } of newItems) {
      const at = enteredAt(item, snapshot);
      if (at === null) {
        uncertain = true;
        continue;
      }
      // 与正在等待的工单同一时刻时也无法确定顺序。
      if (at < previousCutoff || (at === previousCutoff && state.pending?.at !== at)) continue;
      if (!newest || at > newest.at) {
        newest = { id, number: ticketNumber(item), at };
        tied = false;
      } else if (at === newest.at) {
        tied = true;
      }
    }

    if (uncertain) state.pending = null;
    if (!newest) return;
    const sameTimeAsPending = newest.at === state.pending?.at;
    state.latestAt = newest.at;
    state.pending = !uncertain && !tied && !sameTimeAsPending && newest.id && newest.number
      ? { ...newest, deadline: Date.now() + DOM_WAIT_MS, reserved: false }
      : null;
  }

  function takeButton(number) {
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return null;
    const matches = [];
    for (const button of document.querySelectorAll(ROW_SELECTOR + " button")) {
      if (button.matches(':disabled, [aria-disabled="true"]') ||
          button.textContent.trim() !== "接手" || !button.getClientRects().length) continue;
      const numbers = button.closest(ROW_SELECTOR).querySelectorAll(NUMBER_SELECTOR);
      if (numbers.length === 1 && numbers[0].textContent.trim() === number) matches.push(button);
    }
    return matches.length === 1 ? matches[0] : null;
  }

  function isCurrent(state) {
    return state === current && state.endpoint === queueEndpoint();
  }

  function activeTarget(state) {
    const target = state.pending;
    const now = Date.now();
    if (!target || (now < target.deadline && now - target.at <= MAX_AGE_MS)) return target;
    state.pending = null;
    return null;
  }

  function waitForTarget(state) {
    state.timer = setTimeout(() => {
      if (!isCurrent(state)) return;
      const target = activeTarget(state);
      if (!target) return;
      // 目标行渲染后再读一次队列，确认它仍在队列且没有更新的工单。
      if (takeButton(target.number)) refresh();
      else waitForTarget(state);
    }, RETRY_MS);
  }

  async function openVerification(state) {
    const target = activeTarget(state);
    if (!target) return;
    if (!takeButton(target.number)) {
      waitForTarget(state);
      return;
    }

    if (!target.reserved) {
      try {
        target.reserved = await chrome.runtime.sendMessage({
          action: "reserveTake",
          ticketNo: target.number
        });
      } catch {
        target.reserved = false;
      }
      if (!isCurrent(state)) return;
      if (!target.reserved) {
        state.pending = null;
        return;
      }
    }

    if (refreshQueued || !activeTarget(state)) return;
    const button = takeButton(target.number);
    if (!button) {
      waitForTarget(state);
      return;
    }
    state.pending = null;
    button.click();
    console.log("[抢单助手] 已打开接手验证：", target.number);
    chrome.runtime.sendMessage({ action: "focusTab" }).catch(() => {});
  }

  async function refresh() {
    const endpoint = queueEndpoint();
    if (endpoint !== (current?.endpoint ?? null)) {
      clearTimeout(current?.timer);
      current = endpoint ? { endpoint, seen: new Set(), latestAt: null, pending: null, failures: 0 } : null;
    }
    if (!current) return;
    if (checking) {
      refreshQueued = true;
      return;
    }

    const state = current;
    clearTimeout(state.timer);
    checking = true;
    try {
      const snapshot = await fetchQueue(state.endpoint);
      if (!isCurrent(state)) return;
      if (!snapshot) {
        if (state.failures++ < FETCH_RETRIES) state.timer = setTimeout(refresh, RETRY_MS);
        return;
      }
      state.failures = 0;
      updatePending(state, snapshot);
      if (!refreshQueued) await openVerification(state);
    } finally {
      checking = false;
      if (refreshQueued) {
        refreshQueued = false;
        void refresh();
      }
    }
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.grabAssistant === "queue-event") void refresh();
  });
  window.navigation?.addEventListener("currententrychange", refresh);
  window.addEventListener("popstate", refresh);
  setInterval(refresh, POLL_MS);
  void refresh();
})();
