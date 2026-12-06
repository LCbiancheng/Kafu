"use strict";

// 只为队列开始监控后出现的最新工单打开验证，验证模式由扩展设置控制。
(() => {
  // BEGIN QUEUE SELECTION
  const QueueSelection = (() => {
  const QUEUE_FIELDS = [
    "enqueuedAt", "enqueueAt", "enterAt", "enteredAt", "queueAt", "queuedAt",
    "enqueued_at", "entered_at", "queued_at", "enterTime", "enteredTime",
    "queueTime", "queuedTime", "pushAt", "pushTime", "arriveAt", "arrivedAt"
  ];
  const WAIT_MS_FIELDS = ["waitMs", "waitingMs", "waitMilliseconds", "elapsedMs"];
  const WAIT_SECONDS_FIELDS = ["waitSeconds", "waitingSeconds", "waitedSeconds", "waitSec", "waitingSec", "elapsedSeconds", "elapsedSec", "pendingSeconds"];
  function text(value) {
    return typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";
  }
  function number(item) { return text(item?.ticketNo ?? item?.no ?? item?.number ?? item?.code); }
  function id(item) { return text(item?.id ?? item?.ticketId) || number(item); }
  function numeric(value) {
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) return NaN;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }
  function enteredAt(item, snapshot) {
    for (const field of QUEUE_FIELDS) {
      const value = item[field];
      const n = numeric(value);
      const at = Number.isFinite(n) ? n * (n < 1e12 ? 1000 : 1)
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) ? Date.parse(value) : NaN;
      if (at > 0 && at <= snapshot.receivedAt + 5000) return Math.min(at, snapshot.receivedAt);
    }
    for (const field of WAIT_MS_FIELDS) {
      const wait = numeric(item[field]);
      if (Number.isFinite(wait)) return snapshot.requestedAt - wait;
    }
    for (const field of WAIT_SECONDS_FIELDS) {
      const wait = numeric(item[field]);
      if (Number.isFinite(wait)) return snapshot.requestedAt - (wait + 1) * 1000;
    }
    // createdAt 是工单创建时间，不能代表进入待审核/需核对队列的时间。
    return null;
  }

  class QueueSelection {
    constructor({ maxAgeMs = 120000, domWaitMs = 8000, note = () => {}, onDrop = () => {} } = {}) {
      this.maxAgeMs = maxAgeMs;
      this.domWaitMs = domWaitMs;
      this.note = note;
      this.onDrop = onDrop;
      this.seen = new Set();
      this.candidates = new Map();
      this.invalid = new Set();
      this.latestAt = null;
      this.pending = null;
      this.sequence = 0;
      this.stats = { total: 0, unassigned: 0 };
    }
    drop(key, reason) {
      const candidate = this.candidates.get(key);
      if (!candidate) return;
      this.candidates.delete(key);
      if (this.pending === candidate) this.pending = null;
      this.note("skipped", { ticketNo: candidate.number, reason });
      this.onDrop(candidate);
    }
    clear(reason) {
      for (const key of [...this.candidates.keys()]) this.drop(key, reason);
    }
    attempted(candidate) {
      candidate.attempted = true;
      this.candidates.delete(candidate.id);
      if (this.pending === candidate) this.pending = null;
    }
    target(now = Date.now()) {
      for (const candidate of [...this.candidates.values()]) {
        if (now - candidate.at > this.maxAgeMs || now - candidate.observedAt > this.maxAgeMs) {
          this.drop(candidate.id, "新单等待已超过两分钟");
        }
      }
      if (this.pending && now >= this.pending.deadline) this.drop(this.pending.id, "等待可点击接手按钮已超时");
      const best = [...this.candidates.values()].filter(item => item.available !== false).sort((a, b) => b.at - a.at || a.sequence - b.sequence)[0] || null;
      if (best !== this.pending) {
        if (this.pending) this.pending.deadline = null;
        this.pending = best;
        if (best) best.deadline = now + this.domWaitMs;
      }
      return this.pending;
    }
    update(snapshot) {
      const byId = new Map();
      const byNumber = new Map();
      const ambiguous = new Set();
      for (const item of snapshot.items) {
        if (!item || typeof item !== "object") continue;
        const key = id(item), label = number(item);
        if (!key) continue;
        if (byId.has(key) && number(byId.get(key)) !== label) ambiguous.add(key);
        byId.set(key, item);
        if (label) {
          if (byNumber.has(label) && byNumber.get(label) !== key) {
            ambiguous.add(key);
            ambiguous.add(byNumber.get(label));
          }
          byNumber.set(label, key);
        }
      }
      this.stats = { total: byId.size, unassigned: [...byId.values()].filter(item => item.assignedAdminId == null).length };
      if (this.latestAt === null) {
        for (const key of byId.keys()) this.seen.add(key);
        this.latestAt = snapshot.receivedAt;
        this.note("baseline", { reason: "监控已就绪；启动时已有 " + snapshot.items.length + " 单不自动接手" });
        return;
      }
      for (const candidate of [...this.candidates.values()]) {
        const item = byId.get(candidate.id);
        if (!item || ambiguous.has(candidate.id)) {
          if (candidate.available !== false) {
            candidate.available = false;
            this.note("row-wait", { ticketNo: candidate.number, reason: "目标暂不在快照中或编号重复，等待重新核实，不点击" });
            this.onDrop(candidate);
          }
        } else if (item.assignedAdminId != null || number(item) !== candidate.number) {
          this.drop(candidate.id, "目标已被接手或编号发生变化");
        } else {
          candidate.available = true;
        }
      }
      for (const [key, item] of byId) {
        if (this.seen.has(key)) continue;
        const label = number(item);
        if (ambiguous.has(key) || !label) {
          if (!this.invalid.has(key)) {
            this.invalid.add(key);
            this.note("skipped", { ticketNo: label, reason: "编号缺失或不唯一，等待后续快照补全" });
          }
          continue;
        }
        this.invalid.delete(key);
        this.seen.add(key);
        if (item.assignedAdminId != null) {
          this.note("skipped", { ticketNo: label, reason: "队列标记该工单已有处理人，不自动点击", text: "assignedAdminId=" + String(item.assignedAdminId).slice(0, 40) });
          continue;
        }
        const queueAt = enteredAt(item, snapshot);
        const at = queueAt ?? snapshot.receivedAt;
        if (snapshot.receivedAt - at > this.maxAgeMs) {
          this.note("skipped", { ticketNo: label, reason: "明确的入队等待时间已超过两分钟" });
          continue;
        }
        const candidate = { id: key, number: label, at, observedAt: snapshot.receivedAt, sequence: ++this.sequence, reserved: false, attempted: false, deadline: null };
        this.candidates.set(key, candidate);
        this.note("target-found", { ticketNo: label, reason: queueAt === null ? "监控基线后首次出现，创建时间不作为入队时间" : "监控基线后首次出现，入队时间有效" });
      }
      const candidate = this.target(snapshot.receivedAt);
      if (candidate) this.latestAt = Math.max(this.latestAt, candidate.at);
    }
  }
  QueueSelection.enteredAt = enteredAt;
  return QueueSelection;
  })();
  // END QUEUE SELECTION
  const MAX_AGE_MS = 120_000;
  const POLL_MS = 4000;
  const RETRY_MS = 400;
  const DOM_WAIT_MS = 8000;
  const ROW_SELECTOR = ".flex.cursor-pointer.items-start.gap-3";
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
      if (response.status === 429 || response.status === 503) {
        const header = response.headers?.get?.("Retry-After");
        const seconds = header == null ? NaN : Number(header);
        const at = header && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
        const retryAfter = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Number.isFinite(at) ? Math.max(0, at - Date.now()) : 2000;
        return { error: "throttled", retryAfter };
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

  function enteredAt(item, snapshot) { return QueueSelection.enteredAt(item, snapshot); }
  function updatePending(state, snapshot) {
    const starting = state.latestAt === null;
    state.update(snapshot);
    for (const item of snapshot.items) {
      const label = String(item?.ticketNo ?? item?.no ?? item?.number ?? item?.code ?? "").trim();
      if (label) { state.domKnownNumbers.add(label); state.domPendingNumbers.delete(label); }
    }
    checkForVisibleNewRows(state);
    if (starting) notify("监控已就绪，开始监控新入队工单。", "busy", "监控中");
  }
  function notify(message, tone = "busy", title = globalThis.grabAssistantQueue.label) {
    globalThis.grabAssistantVerification?.notify?.(message, tone, title);
  }
  function releaseCandidate(candidate) {
    if (candidate.reserved && !candidate.attempted) {
      chrome.runtime.sendMessage({ action: "releaseTake", ticketNo: candidate.number }).catch(() => {});
      candidate.reserved = false;
    }
  }

  function takeButton(number) {
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return null;
    const matches = [];
    const sameNumber = node => (node.dataset?.ticketNo || node.textContent || "").trim() === number;
    for (const button of document.querySelectorAll("button")) {
      if (button.textContent.trim() !== "接手" || button.matches(':disabled, [aria-disabled="true"]') || !button.getClientRects().length) continue;
      let row = button.closest(ROW_SELECTOR);
      if (row && Array.from(row.querySelectorAll('.font-mono, [data-ticket-no], code')).filter(sameNumber).length === 1 &&
          Array.from(row.querySelectorAll('button')).filter(node => node.textContent.trim() === '接手').length === 1) {
        matches.push(button);
        continue;
      }
      row = button.parentElement;
      for (let level = 0; row && level < 6; level++, row = row.parentElement) {
        const numbers = Array.from(row.querySelectorAll('.font-mono, [data-ticket-no], code')).filter(sameNumber);
        const actions = Array.from(row.querySelectorAll("button")).filter(node => node.textContent.trim() === "接手");
        if (numbers.length === 1 && actions.length === 1 && actions[0] === button) {
          matches.push(button);
          break;
        }
        if (actions.length > 1) break;
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  // 页面已渲染新单但即时通知缺失时，直接唤醒同一个串行查单流程。
  // 仅首次出现且具有唯一可点击接手按钮的编号触发；不直接点击、不缩短限流等待。
  function checkForVisibleNewRows(state = current) {
    if (!state || !isCurrent(state) || state.latestAt === null || Date.now() < state.notBefore) return;
    let discovered = false;
    for (const node of document.querySelectorAll('.font-mono, [data-ticket-no], code')) {
      const number = (node.dataset?.ticketNo || node.textContent || "").trim();
      if (!number || number.length > 80 || state.domKnownNumbers.has(number)) continue;
      const button = takeButton(number);
      if (!button) continue;
      let row = button.parentElement, unambiguous = false;
      for (let level = 0; row && level < 6; level++, row = row.parentElement) {
        const actions = Array.from(row.querySelectorAll("button")).filter(node => node.textContent.trim() === "接手");
        if (actions.length > 1) break;
        const numbers = row.querySelectorAll('.font-mono, [data-ticket-no], code');
        if (actions.length === 1 && actions[0] === button && numbers.length === 1) { unambiguous = true; break; }
      }
      if (!unambiguous) continue;
      state.domKnownNumbers.add(number);
      state.domDetectedAt.set(number, Date.now());
      state.domPendingNumbers.add(number);
      state.domRetryCount = 0;
      note("dom-event", { ticketNo: number, reason: "页面出现新单，立即核实接手，无需等待轮询" });
      discovered = true;
    }
    if (discovered) void refresh();
  }

  function isCurrent(state) {
    return state === current && state.endpoint === queueEndpoint();
  }

  function activeTarget(state) { return state.target(Date.now()); }

  function waitForTarget(state) {
    state.waitingForDom = true;
    targetObserver.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["disabled", "aria-disabled", "class", "style", "hidden"]
    });
    if (state.pending && !state.pending.loggedDomWait) {
      state.pending.loggedDomWait = true;
      note("row-wait", { ticketNo: state.pending.number, reason: "已发现新单，等待页面出现可点击的接手按钮" });
      notify("工单 " + state.pending.number + "：已发现新单，等待接手按钮出现。", "busy", "等待页面渲染");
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
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) {
      target.waitingOnDialog = true;
      target.deadline = Infinity;
      waitForTarget(state);
      return;
    }
    if (target.waitingOnDialog) {
      target.waitingOnDialog = false;
      target.deadline = Date.now() + DOM_WAIT_MS;
    }
    if (!target.focusRequested) {
      target.focusRequested = true;
      chrome.runtime.sendMessage({ action: "focusTab" }).catch(() => {});
    }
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
      if (!isCurrent(state)) { releaseCandidate(target); return; }
      if (!target.reserved) {
        note("reservation-denied", { ticketNo: target.number, reason: "后台未分配点击机会，可能该单已在其他标签页处理" });
        state.drop(target.id, "该工单已由其他标签页处理，不重复点击");
        return;
      }
    }

    if (refreshQueued || activeTarget(state) !== target) return;
    const button = takeButton(target.number);
    if (!button) {
      waitForTarget(state);
      return;
    }
    if (typeof globalThis.grabAssistantVerification?.arm !== "function") {
      note("initialization-error", { ticketNo: target.number, reason: "验证模块未就绪，请重新加载并刷新网页" });
      notify("验证模块尚未就绪，请重新加载插件并刷新网页。", "notice", "插件尚未就绪");
      waitForTarget(state);
      return;
    }
    if (globalThis.grabAssistantVerification.arm(target.number) === false) {
      if (!target.loggedBusy) {
        target.loggedBusy = true;
        note("busy", { ticketNo: target.number, reason: "上一单仍在验证中，保留新单等待" });
      }
      waitForTarget(state);
      return;
    }
    state.attempted(target);
    button.click();
    state.lastOpenedAt = Date.now();
    state.lastOpenedTicket = target.number;
    const detectedAt = state.domDetectedAt.get(target.number);
    note("opened", { ticketNo: target.number,
      elapsedMs: Date.now() - (detectedAt ?? target.observedAt),
      reason: detectedAt == null ? "接口发现新单至接手按钮点击" : "页面发现新单至接手按钮点击" });
    state.domDetectedAt.delete(target.number);
    console.log("[待审核助手] 已打开接手验证：", target.number);
    const next = activeTarget(state);
    if (next) {
      next.waitingOnDialog = true;
      next.deadline = Infinity;
      waitForTarget(state);
    }
  }

  async function refresh() {
    const endpoint = queueEndpoint();
    const queueChanged = endpoint !== (current?.endpoint ?? null);
    if (queueChanged) {
      stopWaitingForTarget(current);
      current?.clear("队列已切换，结束未点击的目标");
      clearTimeout(current?.timer);
      current = endpoint ? Object.assign(new QueueSelection({
        maxAgeMs: MAX_AGE_MS, domWaitMs: DOM_WAIT_MS, note, onDrop: releaseCandidate
      }), {
        endpoint, failures: 0, notBefore: 0,
        lastAttemptAt: null, lastSuccessAt: null, baselineCount: null,
        lastOpenedAt: null, lastOpenedTicket: "", error: "",
        domKnownNumbers: new Set(), domDetectedAt: new Map(), domPendingNumbers: new Set(), domRetryCount: 0
      }) : null;
    }
    if (!current || queueChanged) publishMonitorStatus();
    if (!current) return;
    if (Date.now() < current.notBefore) {
      clearTimeout(current.timer);
      current.timer = setTimeout(refresh, Math.min(2147483647, current.notBefore - Date.now()));
      return;
    }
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
        const changed = state.error !== snapshot.error;
        state.error = snapshot.error;
        const wait = snapshot.error === "throttled" ? Math.max(1000, snapshot.retryAfter || 2000)
          : ["login", "permission"].includes(snapshot.error) ? 30000
          : Math.min(8000, RETRY_MS * 2 ** Math.min(state.failures++, 4));
        state.notBefore = Date.now() + wait;
        note("query-failed", { reason: snapshot.error, text: "等待 " + wait + " 毫秒后再查询" });
        if (changed) {
          const messages = { throttled: "网站限流，按网站要求暂停查询后重试。", login: "需要重新登录，自动接手暂时停止。", permission: "当前账号没有队列访问权限。" };
          notify(messages[snapshot.error] || "队列查询失败，稍后自动重试。", "notice", "监控暂停");
        }
        state.timer = setTimeout(refresh, Math.min(2147483647, wait));
        return;
      }
      state.notBefore = 0;
      state.failures = 0;
      state.error = "";
      state.lastSuccessAt = snapshot.receivedAt;
      if (state.latestAt === null) state.baselineCount = snapshot.items.length;
      updatePending(state, snapshot);
      if (!refreshQueued) await openVerification(state);
      // 页面可能先于队列接口更新：仅为真实新行补查两次，之后恢复原有轮询。
      if (state.domPendingNumbers.size && state.domRetryCount < 2) {
        clearTimeout(state.timer);
        state.domRetryCount++;
        state.timer = setTimeout(refresh, 200 * state.domRetryCount);
      }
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
      contentVersion: globalThis.grabAssistantQueue.version,
      queueCount: current.stats.total,
      unassignedCount: current.stats.unassigned,
      pendingCount: current.candidates.size,
      nextAttemptAt: current.notBefore || null,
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

  const newOrderObserver = new MutationObserver(() => checkForVisibleNewRows());
  newOrderObserver.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["disabled", "aria-disabled", "class", "style", "hidden", "data-ticket-no"]
  });

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.grabAssistant === "queue-event-review") {
      note("queue-event");
      void refresh();
    }
  });
  window.navigation?.addEventListener("currententrychange", refresh);
  window.addEventListener("popstate", refresh);
  setInterval(refresh, POLL_MS);
  void refresh();
})();
