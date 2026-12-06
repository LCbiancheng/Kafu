"use strict";

// 只为队列开始监控后出现的最新工单打开验证，验证模式由扩展设置控制。
(() => {
  const MAX_AGE_MS = 120_000;
  // 事件通道正常时，轮询只是兜底，可以放慢；长时间收不到事件时收紧，补偿漏掉的通知。
  const POLL_MS_EVENTS = 8000;
  const POLL_MS_SILENT = 3000;
  const LIVE_WINDOW_MS = 90_000;
  // 两次队列请求之间的最小间隔：事件密集时合并，避免把接口打成限流。
  const MIN_GAP_MS = 300;
  // 请求超时与轮询间隔解耦，慢响应不再被轮询周期掐断。
  const REQUEST_TIMEOUT_MS = 10_000;
  const RETRY_MS = 400;
  const FETCH_RETRIES = 3;
  const DOM_WAIT_MS = 8000;
  // 页面已渲染新单时直接点击，省掉一次队列接口往返。
  const FAST_DOM_CLICK = true;
  const FAST_DOM_DELAYS = [45, 110];
  const ROW_SELECTOR = ".flex.cursor-pointer.items-start.gap-3";
  const NUMBER_SELECTOR = ".font-mono.text-xs";
  const DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"], dialog[open]';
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
  let lastLiveAt = 0;
  let pollTimer = null;
  let pollTick = 0;
  let fastTimers = [];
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

  function retryAfterMs(response) {
    const header = response.headers?.get?.("Retry-After");
    if (!header) return 0;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const at = Date.parse(header);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
  }

  async function fetchQueue(endpoint) {
    const requestedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (response.status === 401 || (response.redirected && new URL(response.url).pathname === "/admin/login")) {
        return { error: "login" };
      }
      if (response.status === 403) return { error: "permission" };
      // 被限流或服务端过载时按服务端给的等待时间退避，不做密集重试。
      if (response.status === 429 || response.status === 503) {
        return { error: "throttled", retryAfter: retryAfterMs(response) };
      }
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
      // 页面直点已经处理过的工单不再走接口路径，避免重复打开验证。
      if (state.claimed.has(ticketNumber(item))) continue;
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

  // 一次读取当前页面上所有工单行及其「接手」按钮。
  function rowEntries() {
    const entries = [];
    for (const row of document.querySelectorAll(ROW_SELECTOR)) {
      const numbers = row.querySelectorAll(NUMBER_SELECTOR);
      if (numbers.length !== 1) continue;
      const number = numbers[0].textContent.trim();
      if (!number) continue;
      let button = null;
      for (const candidate of row.querySelectorAll("button")) {
        if (candidate.textContent.trim() !== "接手") continue;
        if (candidate.matches(':disabled, [aria-disabled="true"]') || !candidate.getClientRects().length) continue;
        button = candidate;
      }
      entries.push({ number, button });
    }
    return entries;
  }

  function dialogOpen() {
    return Boolean(document.querySelector(DIALOG_SELECTOR));
  }

  function takeButton(number) {
    if (dialogOpen()) return null;
    const matches = rowEntries().filter(entry => entry.button && entry.number === number)
      .map(entry => entry.button);
    return matches.length === 1 ? matches[0] : null;
  }

  // 记录页面与接口的一致性：只有两边对得上，页面里多出来的那一行才能确认是新单。
  function trackDom(state, items) {
    const numbers = new Set();
    for (const item of items) {
      const number = ticketNumber(item);
      if (number) numbers.add(number);
    }
    state.apiNumbers = numbers;
    for (const number of numbers) state.knownNumbers.add(number);
    const domNumbers = rowEntries().map(entry => entry.number);
    const unknown = domNumbers.filter(number => !numbers.has(number));
    state.domTrusted = unknown.length <= 1 && domNumbers.length - unknown.length === numbers.size;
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

  async function reserveAndClick(state, number, source) {
    let reserved = false;
    try {
      reserved = await chrome.runtime.sendMessage({ action: "reserveTake", ticketNo: number });
    } catch {
      reserved = false;
    }
    if (!isCurrent(state)) return;
    if (!reserved) {
      state.claimed.delete(number);
      note("reservation-denied", { ticketNo: number, reason: "后台未分配点击机会，可能该单已在其他标签页处理" });
      return;
    }
    const button = takeButton(number);
    if (!button) {
      // 页面已经刷新或工单被拿走，把名额还给接口路径，避免漏掉这张单。
      state.claimed.delete(number);
      note("skipped", { ticketNo: number, reason: "接手按钮已不可点击，页面可能已刷新" });
      return;
    }
    state.knownNumbers.add(number);
    state.pending = null;
    globalThis.grabAssistantVerification?.arm(number);
    button.click();
    state.lastOpenedAt = Date.now();
    state.lastOpenedTicket = number;
    note("opened", { ticketNo: number, reason: source });
    console.log("[需核对助手] 已打开接手验证：", number);
    chrome.runtime.sendMessage({ action: "focusTab" }).catch(() => {});
  }

  // 快路径：页面已经渲染出接口快照里没有的新单，且只有一条可点击时直接接手。
  // 条件不满足就返回 false，交给原来的接口路径判断，不改变原有判定逻辑。
  function domFastPath() {
    const state = current;
    if (!FAST_DOM_CLICK || !state || state.latestAt === null || !state.domTrusted) return false;
    if (state.pending || dialogOpen()) return false;
    const fresh = rowEntries().filter(entry => entry.button &&
      !state.apiNumbers.has(entry.number) && !state.knownNumbers.has(entry.number) &&
      !state.claimed.has(entry.number));
    if (fresh.length !== 1) return false;
    const number = fresh[0].number;
    state.claimed.add(number);
    void reserveAndClick(state, number, "页面已渲染新单，直接点击");
    return true;
  }

  function clearFastTimers() {
    for (const timer of fastTimers) clearTimeout(timer);
    fastTimers = [];
  }

  function onQueueEvent() {
    note("queue-event");
    lastLiveAt = Date.now();
    clearFastTimers();
    if (domFastPath()) return;
    // 页面自己的列表可能稍后才渲染，短时间内再探两次；接口查询同时进行，互不阻塞。
    for (const delay of FAST_DOM_DELAYS) {
      fastTimers.push(setTimeout(() => { domFastPath(); }, delay));
    }
    void refresh();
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
      clearFastTimers();
      current = endpoint ? {
        endpoint, seen: new Set(), claimed: new Set(), apiNumbers: new Set(),
        knownNumbers: new Set(), domTrusted: false,
        latestAt: null, pending: null, failures: 0,
        lastAttemptAt: null, lastRequestAt: 0, lastSuccessAt: null, baselineCount: null,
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
    clearTimeout(state.timer);
    const gap = Date.now() - state.lastRequestAt;
    if (state.lastRequestAt && gap < MIN_GAP_MS) {
      state.timer = setTimeout(refresh, MIN_GAP_MS - gap);
      return;
    }
    stopWaitingForTarget(state);
    checking = true;
    state.lastAttemptAt = Date.now();
    state.lastRequestAt = Date.now();
    try {
      const snapshot = await fetchQueue(state.endpoint);
      if (!isCurrent(state)) return;
      if (snapshot.error) {
        state.error = snapshot.error;
        if (snapshot.error === "throttled") {
          // 服务端明确要求等待时不做密集重试，避免越重试越被限流。
          const wait = Math.min(60_000, Math.max(2000, snapshot.retryAfter || 0)) + Math.floor(Math.random() * 400);
          note("query-failed", { reason: "throttled", text: "等待 " + wait + " 毫秒后重试" });
          state.timer = setTimeout(refresh, wait);
          return;
        }
        note("query-failed", { reason: snapshot.error });
        const attempt = state.failures++;
        if (attempt < FETCH_RETRIES) {
          // 指数退避加抖动，连续失败时不再每 400 毫秒打一次接口。
          const delay = Math.min(8000, RETRY_MS * 2 ** attempt) + Math.floor(Math.random() * 200);
          state.timer = setTimeout(refresh, delay);
        }
        return;
      }
      state.failures = 0;
      state.error = "";
      state.lastSuccessAt = snapshot.receivedAt;
      if (state.latestAt === null) state.baselineCount = snapshot.items.length;
      trackDom(state, snapshot.items);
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

  function pollInterval() {
    return Date.now() - lastLiveAt < LIVE_WINDOW_MS ? POLL_MS_EVENTS : POLL_MS_SILENT;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      // 只有持锁标签页全速轮询，其余标签页靠页面事件通知，轮询降到三分之一。
      if (isLeader() || (++pollTick % 3) === 0) void refresh();
      schedulePoll();
    }, pollInterval());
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
    if (event.data?.grabAssistant === "live-heartbeat") {
      lastLiveAt = Date.now();
      return;
    }
    if (event.data?.grabAssistant === "queue-event-check") {
      onQueueEvent();
    }
  });
  window.navigation?.addEventListener("currententrychange", refresh);
  window.addEventListener("popstate", refresh);

  // 多个队列标签页同时轮询会把接口请求翻倍，用 Web Locks 选出主标签页。
  // 拿不到锁的标签页仍会响应页面事件，只是把兜底轮询降频。
  const LOCK_NAME = "grab-assistant-poll-" + globalThis.grabAssistantQueue.tab;
  let lockHeld = false;
  function isLeader() {
    return lockHeld || !navigator.locks?.request;
  }
  function tryBecomeLeader() {
    if (lockHeld || !navigator.locks?.request) return;
    navigator.locks.request(LOCK_NAME, { ifAvailable: true }, lock => {
      if (!lock) return;
      lockHeld = true;
      void refresh();
      // 一直持有到标签页关闭，锁会自动释放给其他标签页。
      return new Promise(() => {});
    }).catch(() => {});
  }
  tryBecomeLeader();
  setInterval(() => { if (!lockHeld) tryBecomeLeader(); }, 2000);

  schedulePoll();
  void refresh();
})();
