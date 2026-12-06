"use strict";

// 只为队列开始监控后出现的最新工单打开验证，验证模式由扩展设置控制。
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

  const note = (phase, fields) => globalThis.grabAssistantRecord?.(phase, fields);
  let current = null;
  let checking = false;
  let refreshQueued = false;
  const monitorPorts = new Set();
  let publishedStatus = "";
  // 仅在已确认的新单等待页面渲染时监听，不增加定时查询频率。
  const targetObserver = new MutationObserver(() => {
    const state = current;
    if (!state?.waitingForDom || !isCurrent(state)) return;
    const target = activeTarget(state);
    if (!target) {
      stopWaitingForTarget(state);
      return;
    }
    if (!takeButton(target.number)) return;
    stopWaitingForTarget(state);
    clearTimeout(state.timer);
    // 保留原有复查：工单仍未被接手、仍为最新目标时才允许点击。
    void refresh();
  });

  function stopWaitingForTarget(state) {
    if (state) state.waitingForDom = false;
    targetObserver.disconnect();
  }

  function queueEndpoint() {
    if (!globalThis.grabAssistantMatchesQueue()) return null;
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
      if (response.status === 401 || (response.redirected && new URL(response.url).pathname === "/admin/login")) {
        return { error: "login" };
      }
      if (response.status === 403) return { error: "permission" };
      if (!response.ok) return { error: "http" };
      const receivedAt = Date.now();
      try {
        const data = await response.json();
        return Array.isArray(data?.items) ? { items: data.items, requestedAt, receivedAt } : { error: "format" };
      } catch {
        return { error: "format" };
      }
    } catch {
      return { error: "network" };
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
      note("baseline", { reason: "启动基线，跳过已有 " + snapshot.items.length + " 单" });
      return;
    }

    if (state.pending) {
      const item = byId.get(state.pending.id);
      if (!item || item.assignedAdminId != null || ticketNumber(item) !== state.pending.number) {
        note("skipped", { ticketNo: state.pending.number, reason: "目标工单已移出队列、已被接手或编号发生变化" });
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
        note("skipped", { ticketNo: ticketNumber(item), reason: "缺少有效入队时间，无法判断是否为最新新单" });
        continue;
      }
      // 与正在等待的工单同一时刻时也无法确定顺序。
      if (at < previousCutoff || (at === previousCutoff && state.pending?.at !== at)) {
        note("skipped", { ticketNo: ticketNumber(item), reason: "工单时间未晚于监控基线或最新工单，或已超过两分钟" });
        continue;
      }
      if (!newest || at > newest.at) {
        newest = { id, number: ticketNumber(item), at };
        tied = false;
      } else if (at === newest.at) {
        tied = true;
      }
    }

    if (uncertain) state.pending = null;
    if (tied) note("skipped", { ticketNo: newest?.number || "", reason: "最新工单入队时间相同，无法确定先后" });
    if (!newest) return;
    const sameTimeAsPending = newest.at === state.pending?.at;
    if (sameTimeAsPending) note("skipped", { ticketNo: newest.number, reason: "与正在等待的工单入队时间相同，无法确定先后" });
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
    note("skipped", { ticketNo: target.number, reason: "等待可点击目标已超时，或工单已超过两分钟" });
    state.pending = null;
    return null;
  }

  function waitForTarget(state) {
    state.waitingForDom = true;
    targetObserver.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["disabled", "aria-disabled", "class", "style", "hidden"]
    });
    if (state.pending && !state.pending.loggedDomWait) {
      state.pending.loggedDomWait = true;
      note("row-wait", { ticketNo: state.pending.number, reason: "已发现新单，等待页面出现可点击的接手按钮" });
    }
    state.timer = setTimeout(() => {
      if (!isCurrent(state)) { stopWaitingForTarget(state); return; }
      const target = activeTarget(state);
      if (!target) { stopWaitingForTarget(state); return; }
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
        note("reservation-denied", { ticketNo: target.number, reason: "后台未分配点击机会，可能该单已在其他标签页处理" });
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
    globalThis.grabAssistantVerification?.arm(target.number);
    button.click();
    state.lastOpenedAt = Date.now();
    state.lastOpenedTicket = target.number;
    note("opened", { ticketNo: target.number });
    console.log("[需核对助手] 已打开接手验证：", target.number);
    chrome.runtime.sendMessage({ action: "focusTab" }).catch(() => {});
  }

  async function refresh() {
    const endpoint = queueEndpoint();
    const queueChanged = endpoint !== (current?.endpoint ?? null);
    if (queueChanged) {
      stopWaitingForTarget(current);
      clearTimeout(current?.timer);
      current = endpoint ? {
        endpoint, seen: new Set(), latestAt: null, pending: null, failures: 0,
        lastAttemptAt: null, lastSuccessAt: null, baselineCount: null,
        lastOpenedAt: null, lastOpenedTicket: "", error: ""
      } : null;
    }
    if (!current || queueChanged) publishMonitorStatus();
    if (!current) return;
    if (checking) {
      refreshQueued = true;
      return;
    }

    const state = current;
    stopWaitingForTarget(state);
    clearTimeout(state.timer);
    checking = true;
    state.lastAttemptAt = Date.now();
    try {
      const snapshot = await fetchQueue(state.endpoint);
      if (!isCurrent(state)) return;
      if (snapshot.error) {
        state.error = snapshot.error;
        note("query-failed", { reason: snapshot.error });
        if (state.failures++ < FETCH_RETRIES) state.timer = setTimeout(refresh, RETRY_MS);
        return;
      }
      state.failures = 0;
      state.error = "";
      state.lastSuccessAt = snapshot.receivedAt;
      if (state.latestAt === null) state.baselineCount = snapshot.items.length;
      updatePending(state, snapshot);
      if (!refreshQueued) await openVerification(state);
    } finally {
      checking = false;
      publishMonitorStatus();
      if (refreshQueued) {
        refreshQueued = false;
        void refresh();
      }
    }
  }

  function monitorStatus() {
    const endpoint = queueEndpoint();
    if (!endpoint) {
      return { status: new URL(location.href).pathname === "/admin/login" ? "login" : "inactive" };
    }
    if (!current || current.endpoint !== endpoint) {
      return { status: "starting" };
    }
    return {
      status: current.error || (current.latestAt === null ? "starting" : "watching"),
      tab: new URL(location.href).searchParams.get("tab"),
      lastAttemptAt: current.error ? null : current.lastAttemptAt,
      lastSuccessAt: current.lastSuccessAt,
      baselineCount: current.baselineCount,
      lastOpenedAt: current.lastOpenedAt,
      lastOpenedTicket: current.lastOpenedTicket
    };
  }

  function publishMonitorStatus() {
    if (monitorPorts.size === 0) return;
    const report = monitorStatus();
    const serialized = JSON.stringify(report);
    if (serialized === publishedStatus) return;
    publishedStatus = serialized;
    for (const port of monitorPorts) {
      try {
        port.postMessage(report);
      } catch {
        monitorPorts.delete(port);
      }
    }
  }

  // 状态只发给打开的弹窗，不额外查询队列。
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== "queue-monitor-status") return;
    const report = monitorStatus();
    if (monitorPorts.size === 0) publishedStatus = JSON.stringify(report);
    try {
      port.postMessage(report);
      monitorPorts.add(port);
      port.onDisconnect.addListener(() => monitorPorts.delete(port));
    } catch {
      monitorPorts.delete(port);
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.action === "getMonitorStatus") respond(monitorStatus());
  });

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.grabAssistant === "queue-event-check") {
      note("queue-event");
      void refresh();
    }
  });
  window.navigation?.addEventListener("currententrychange", refresh);
  window.addEventListener("popstate", refresh);
  setInterval(refresh, POLL_MS);
  void refresh();
})();
