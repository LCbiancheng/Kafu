"use strict";

// 只为队列开始监控后出现的最新工单打开验证，验证模式由扩展设置控制。
(() => {
  const lifecycle = globalThis.grabAssistantLifecycle;
  if (!lifecycle?.alive()) return;
  const { setTimeout, clearTimeout, setInterval, queueMicrotask, requestAnimationFrame } = lifecycle;
  // BEGIN QUEUE SELECTION
  // 按用户要求：别人做过、后来被放开的单也不碰。判定两条：
  //   1) 当前无人接手（assignedAdminId == null）；
  //   2) 刚刚入队（5 秒内）——别人做过的旧单不可能刚入队。
  const FRESH_CLAIM_MS = 5000;
  function takeableItem(item) {
    if (!item || item.assignedAdminId != null) return false;
    const raw = item.queuedAt || item.createdAt;
    // 接口正常都会给 queuedAt；万一缺失，退回「仅要求无人接手」的原判定，不至于完全不接单。
    if (!raw) return true;
    const at = Date.parse(raw);
    return !Number.isFinite(at) || Date.now() - at <= FRESH_CLAIM_MS;
  }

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
    constructor({ maxAgeMs = 120000, domWaitMs = 8000, baselineSince = 0, note = () => {}, onDrop = () => {} } = {}) {
      this.maxAgeMs = maxAgeMs;
      // 基线里仍然接手的起点：页面开始加载的时刻减去一点余量
      this.baselineSince = baselineSince;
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
        this.latestAt = snapshot.receivedAt;
        // 启动基线：老单不自动接手。但刚入队（默认 90 秒内）且无人处理的工单仍然接手——
        // 否则页面每刷新一次，队列里刚来的单子就被当成基线跳过，直接漏单。
        let skipped = 0;
        for (const [key, item] of byId) {
          const at = enteredAt(item, snapshot);
          const recovered = this.candidates.get(key);
          const knownPending = recovered && recovered.number === number(item) && snapshot.receivedAt - recovered.observedAt <= this.maxAgeMs;
          const fresh = (knownPending || (at !== null && at >= this.baselineSince)) &&
            item && takeableItem(item) && !ambiguous.has(key) && Boolean(number(item));
          if (!fresh) {
            this.seen.add(key);
            skipped++;
          }
        }
        this.note("baseline", { reason: "监控已就绪；启动时已有 " + snapshot.items.length + " 单，" + skipped + " 单不自动接手（页面加载后入队的仍会接手）" });
        // 全部都是老单时保持原行为；否则继续走下面的候选逻辑，把刚入队的接出来。
        if (skipped === byId.size) return;
      }
      for (const candidate of [...this.candidates.values()]) {
        const item = byId.get(candidate.id);
        if (!item || ambiguous.has(candidate.id)) {
          if (candidate.available !== false) {
            candidate.available = false;
            this.note("row-wait", { ticketNo: candidate.number, reason: "目标暂不在快照中或编号重复，等待重新核实，不点击" });
            this.onDrop(candidate);
          }
        } else if (!takeableItem(item) || number(item) !== candidate.number) {
          this.drop(candidate.id, "目标已不可接手或编号发生变化");
        } else {
          candidate.available = true;
          candidate.apiConfirmedAt = snapshot.receivedAt;
          candidate.reviewShots = item.reviewShots;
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
        if (!takeableItem(item)) {
          this.note("skipped", { ticketNo: label, reason: "该工单已有处理人，按设置不抢别人已接手的单",
            text: "claimable=" + String(item.claimable) + " assigned=" + String(item.assignedAdminId).slice(0, 20) });
          continue;
        }
        const queueAt = enteredAt(item, snapshot);
        const at = queueAt ?? snapshot.receivedAt;
        if (snapshot.receivedAt - at > this.maxAgeMs) {
          this.note("skipped", { ticketNo: label, reason: "明确的入队等待时间已超过两分钟" });
          continue;
        }
        const candidate = { id: key, number: label, at, observedAt: snapshot.receivedAt, sequence: ++this.sequence, reserved: false, attempted: false, deadline: null, apiConfirmedAt: snapshot.receivedAt, reviewShots: item.reviewShots };
        this.candidates.set(key, candidate);
        this.note("target-found", { ticketNo: label, text: "接口ID=" + key, elapsedMs: Math.max(0, snapshot.receivedAt - snapshot.requestedAt), reason: queueAt === null ? "监控基线后首次出现，创建时间不作为入队时间" : "监控基线后首次出现，入队时间有效" });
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
  // /api/admin/queue 不在网站的限流表内（对照 4.6 限流策略确认），可以高频主动查询。
  // 页面自身是 10 秒一次，我们 0.5 秒一次，比等事件早发现最多约 9.5 秒。
  // 保留 429 检测：全局 Cloudflare WAF 阈值未知，触发后会按 Retry-After 退避。
  const POLL_MS = 500;
  const RETRY_MS = 400;
  const DOM_WAIT_MS = 8000;
  // 请求超时与轮询间隔解耦：慢响应不再被 4 秒轮询周期掐断后立刻重试。
  // 实测正常查询 32-42ms，10 秒超时等于把偶发卡顿当成失败并触发长退避。
  // 4 秒足够覆盖网络抖动，又能快速发现真卡死。
  const REQUEST_TIMEOUT_MS = 4_000;
  // 单次失败后立即重试一次（不等待），偶发抖动不必等到下一次轮询。
  const QUICK_RETRY_MS = 120;
  // 启动基线里哪些工单仍然接手：只看「页面开始加载之后才入队」的。
  // 页面加载前插件一直在监控，只有加载期间进来的单子会漏掉；这个窗口实际只有几秒。
  // 余量用来覆盖刷新前最后一次轮询到页面开始加载之间的空档。
  const BASELINE_MARGIN_MS = 2000;
  // 页面重新加载（扩展重载、看门狗重启、崩溃恢复）期间入队的工单，不能因为「页面加载前就在队列里」
  // 而被永久跳过。用 sessionStorage 记住上一次成功查询的时间，把基线回退到那一刻——
  // 只在页面刚加载、且上次查询还在恢复窗口内时生效；冷启动（没有记录）仍按原规则跳过存量工单。
  const SNAPSHOT_KEY = "grab-assistant-last-snapshot-v1-" + globalThis.grabAssistantQueue.tab;
  const RECOVERY_WINDOW_MS = 120_000;
  function lastSnapshotAt() {
    try {
      const value = Number(sessionStorage.getItem(SNAPSHOT_KEY));
      if (!Number.isFinite(value) || value <= 0) return null;
      if (Date.now() - value > RECOVERY_WINDOW_MS) return null;
      return value;
    } catch { return null; }
  }
  function rememberSnapshotAt() {
    try { sessionStorage.setItem(SNAPSHOT_KEY, String(Date.now())); } catch {}
  }
  // 页面新行探测：即时事件缺失时也能立刻发现新单。设为 false 即回到纯事件 + 轮询。
  const DOM_DETECTION = true;
  // 页面直点：页面已渲染出接口里从未出现过的工单时直接接手，省掉一次接口往返。
  // 条件不满足会自动退回「接口确认后再点」的原流程。设为 false 即完全关闭。
  const DOM_DIRECT_CLICK = true;
  // 排除隐藏副本；后台标签页的正常按钮仍具有布局尺寸，无需激活标签页。
  const REQUIRE_VISIBLE_BUTTON = true;
  // DOM 探测的合并窗口：窗口内只扫一次，避免页面频繁重渲染时反复全页扫描。
  const DOM_SCAN_WINDOW_MS = 50;
  // 仅对本地扫描合并，不缓存按钮未启用的结果，避免启用后错过重试。
  // 实时事件是抢单最快的入口，合并窗口只用来吞掉同一批消息，不能变成固定延迟。
  // 200ms 时在 500ms 轮询下平均白等约 40ms；50ms 足够合并同批、几乎不拖慢单条事件。
  const QUERY_MIN_GAP_MS = 25;  // 追击时允许更密的查询（纯 GET，不消耗验证码）；网站 Retry-After 优先。
  // 队列事件只说明「队列变了」，列表本身有几百毫秒的写入延迟：实测事件比工单创建晚 28ms，
  // 那一刻查列表还没有这个单，500ms 后的下一轮又已经被别人接走（TP261209919300）。
  // 所以事件到达后进入一小段高频追击（约 8 次/秒，持续 1.6 秒），直到看见新单为止。
  const EVENT_BURST_MS = 2500;   // 实测入队延迟出现过 1573ms，1.6s 窗口会提前收兵
  const EVENT_BURST_GAP_MS = 0;    // 查询本身约 30ms，间隔归零后实际约 30–35ms 一次
  const ROW_SELECTOR = ".flex.cursor-pointer.items-start.gap-3";
  const note = (phase, fields) => globalThis.grabAssistantRecord?.(phase, fields);
  let current = null;
  let sharedNotBefore = 0;
  let lastRateHeaderNoteAt = 0;
  const rateChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("grab-assistant-rate-cooldown-v1") : null;
  const cooldownReady = chrome.storage?.local?.get({ sharedCooldownUntil: 0 }).then(saved => {
    if (Number.isFinite(saved.sharedCooldownUntil)) sharedNotBefore = Math.max(sharedNotBefore, saved.sharedCooldownUntil);
  }).catch(() => {});

  function rememberCooldown(until, broadcast = true) {
    if (!Number.isFinite(until) || until <= Date.now()) return;
    sharedNotBefore = Math.max(sharedNotBefore, until);
    chrome.storage?.local?.set({ sharedCooldownUntil: sharedNotBefore }).catch(() => {});
    if (broadcast) rateChannel?.postMessage({ type: "cooldown", until: sharedNotBefore });
    // 同步告知后台时钟：冷却期间不要再发 tick，避免网站要求等待时继续打接口。
    try { polling?.notifyCooldown?.(sharedNotBefore); } catch {}
    if (current) {
      current.notBefore = Math.max(current.notBefore, sharedNotBefore);
      current.error = "throttled";
      stopWaitingForTarget(current);
      clearTimeout(current.timer);
      current.timer = setTimeout(refresh, Math.min(2147483647, current.notBefore - Date.now()));
      publishMonitorStatus();
    }
  }
  if (rateChannel) rateChannel.onmessage = event => {
    if (!lifecycle.alive()) return;
    if (event.data?.type === "cooldown") rememberCooldown(event.data.until, false);
  };


  let lastQueueEventNoteAt = 0;
  let checking = false;
  let refreshQueued = false;
  // 诊断计数：只做数字累加，不影响接单；供排查「轮询停摆」时通过 CDP 读取。
  // 其它实时事件带来的工单线索：只记录，用于确认「新单进入队列之前有哪些事件、带什么ID」。
  const liveHints = new Map();
  let lastLiveSignalNoteAt = 0;
  let burstUntil = 0;
  // 同一工单的按 ID 尝试次数改由 claim-entry.js 的连发风暴自己管（带 3 分钟窗口账本），
  // 这里不再维护第二份计数。
  const pollStats = { startedAt: Date.now(), refreshes: 0, stopped: 0, noState: 0, gated: 0, busy: 0,
    fetches: 0, fetchErrors: 0, lastFetchAt: 0, lastFetchMs: 0, lastError: "", lastGatedMs: 0, lastBusyAt: 0 };
  const monitorPorts = new Set();
  let publishedStatus = "";
  const PENDING_KEY = "grab-assistant-pending-v1-" + globalThis.grabAssistantQueue.tab;
  let memoryCheckpoint = null;
  function readPendingCheckpoint() {
    let value = memoryCheckpoint;
    try {
      const stored = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null");
      if (stored && (!value || stored.savedAt >= value.savedAt)) value = stored;
    } catch {}
    if (value?.schema !== 1 || !Number.isFinite(value.savedAt) || Date.now() - value.savedAt > MAX_AGE_MS || value.savedAt > Date.now() + 5000) return null;
    return value;
  }
  function persistPending(state = current) {
    if (!state) return null;
    let saved = null;
    try {
      const candidates = [...state.candidates.values()].filter(item => !item.attempted && !state.directClicked.has(item.number) && Date.now() - item.observedAt <= MAX_AGE_MS)
        .slice(-128).map(({ id, number, at, observedAt, sequence }) => ({ id, number, at, observedAt, sequence }));
      const dom = [...state.domPendingNumbers].filter(number => !state.directClicked.has(number) && Number.isFinite(state.domDetectedAt.get(number)) && Date.now() - state.domDetectedAt.get(number) <= MAX_AGE_MS)
        .slice(-128).map(number => ({ number, at: state.domDetectedAt.get(number) }));
      saved = { schema: 1, savedAt: Date.now(), endpoint: state.endpoint, candidates, dom, handled: [...state.directClicked].slice(-128) };
      memoryCheckpoint = saved;
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(saved));
    } catch { /* 保存不可用时仍保留内存交接，不阻断接单。 */ }
    return saved;
  }
  function restorePending(state, saved, previousOpening) {
    if (!saved || !sameQueueTab(saved.endpoint, state.endpoint)) return;
    const validText = value => typeof value === "string" && value.length > 0 && value.length <= 80;
    let count = 0;
    const releaseNumbers = new Set();
    for (const number of Array.isArray(saved.handled) ? saved.handled.slice(-128) : []) if (validText(number)) state.directClicked.add(number);
    for (const item of Array.isArray(saved.candidates) ? saved.candidates.slice(-128) : []) {
      if (!validText(item.id) || !validText(item.number) || state.directClicked.has(item.number) || !Number.isFinite(item.at) || !Number.isFinite(item.observedAt) || item.observedAt > Date.now() + 5000 || Date.now() - item.observedAt > MAX_AGE_MS) continue;
      state.candidates.set(item.id, { ...item, sequence: ++state.sequence, reserved: false, attempted: false, available: false, deadline: null });
      state.seen.add(item.id);
      state.apiSeenNumbers.add(item.number);
      state.domKnownNumbers.add(item.number);
      releaseNumbers.add(item.number);
      count++;
    }
    for (const item of Array.isArray(saved.dom) ? saved.dom.slice(-128) : []) {
      if (!validText(item.number) || state.directClicked.has(item.number) || !Number.isFinite(item.at) || item.at > Date.now() + 5000 || Date.now() - item.at > MAX_AGE_MS) continue;
      state.domKnownNumbers.add(item.number);state.domPendingNumbers.add(item.number);state.domDetectedAt.set(item.number, item.at);
      releaseNumbers.add(item.number);
      if (saved.endpoint !== state.endpoint) state.domAwaitingFilter.add(item.number);
    }
    state.recoveryReady = Promise.resolve(previousOpening).catch(() => {}).then(() => Promise.all([...releaseNumbers].map(ticketNo => chrome.runtime.sendMessage({ action: "releaseTake", ticketNo }).catch(() => {}))));
    if (count || state.domPendingNumbers.size) note("pending-restored", { reason: "恢复未处理工单 " + count + " 单、页面待确认 " + state.domPendingNumbers.size + " 单；先核对当前队列" });
  }

  // 仅在已确认的新单等待页面渲染时监听，不增加定时查询频率。
  const targetObserver = lifecycle.observe(() => {
    const state = current;
    if (!state?.waitingForDom || !isCurrent(state)) return;
    const target = activeTarget(state);
    if (!target) {
      stopWaitingForTarget(state);
      return;
    }
    if (!takeAction(target)) return;
    stopWaitingForTarget(state);
    clearTimeout(state.timer);
    // 按钮已经出现：直接尝试接手，不再多查一次队列——那一次往返在抢单里就是几百毫秒。
    // 目标是否仍是最新的、是否已被别人接手，由点击后的网站提示来兜底。
    void openVerification(state);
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
    const controller = new AbortController();
    const releaseAbort = lifecycle.onStop(() => controller.abort());
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(endpoint, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      if (response.status === 401 || (response.redirected && new URL(response.url).pathname === "/admin/login")) {
        return { error: "login" };
      }
      if (response.status === 403) return { error: "permission" };
      const headers = {};
      for (const name of ["Retry-After", "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"]) {
        const value = response.headers?.get?.(name);
        if (value) headers[name] = String(value).slice(0, 80);
      }
      if (Object.keys(headers).length && (response.status === 429 || Date.now() - lastRateHeaderNoteAt >= 10000)) {
        lastRateHeaderNoteAt = Date.now();
        note("rate-headers", { reason: "HTTP " + response.status, text: JSON.stringify(headers) });
      }
      if (response.status === 429 || response.status === 503) {
        const header = response.headers?.get?.("Retry-After");
        const seconds = header == null || String(header).trim() === "" ? NaN : Number(header);
        const at = header && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
        let retryAfter = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Number.isFinite(at) ? Math.max(0, at - Date.now()) : NaN;
        if (!Number.isFinite(retryAfter)) {
          try {
            const body = await response.json();
            const message = typeof body?.message === "string" ? body.message : typeof body?.error === "string" ? body.error : "";
            const match = message.match(/(\d+(?:\.\d+)?)\s*(毫秒|秒|分钟)/);
            if (Number.isFinite(body?.retryAfterSeconds)) retryAfter = Math.max(0, body.retryAfterSeconds * 1000);
            else if (match) retryAfter = Number(match[1]) * (match[2] === "分钟" ? 60000 : match[2] === "秒" ? 1000 : 1);
          } catch {}
        }
        if (!Number.isFinite(retryAfter)) retryAfter = response.status === 429 ? 60000 : 5000;
        return { error: "throttled", retryAfter };
      }
      if (!response.ok) return { error: "http" };
      try {
        const data = await response.json();
        const receivedAt = Date.now();
        return Array.isArray(data?.items) ? { items: data.items, requestedAt, receivedAt } : { error: "format" };
      } catch {
        return { error: "format" };
      }
    } catch (error) {
      // 区分「超时」和「真正的网络错误」：超时可以快速重试，断网才需要退避。
      const timedOutResult = timedOut || error?.name === "AbortError";
      return { error: timedOutResult ? "timeout" : "network" };
    } finally { clearTimeout(timeout); releaseAbort(); }
  }

  // 基线起点：默认是页面开始加载前 2 秒；如果上一次成功查询发生在页面加载之前且仍在恢复窗口内，
  // 就把基线回退到那一刻，这样重启期间入队、到现在还没人接的单子仍然会被接手。
  function baselineStart() {
    const loadBased = pageLoadAt() - BASELINE_MARGIN_MS;
    const previous = lastSnapshotAt();
    return previous !== null && previous < loadBased ? previous : loadBased;
  }

  // 页面开始加载的时刻：基线里只有这之后入队的工单才算「我们没看到的」。
  function pageLoadAt() {
    try {
      if (typeof performance !== "undefined" && Number.isFinite(performance.timeOrigin) && performance.timeOrigin > 0) {
        return performance.timeOrigin;
      }
    } catch {
      /* 取不到就按现在算，等于只接刚入队的单子 */
    }
    return Date.now();
  }

  // 两个接口地址是否属于同一个队列（tab 相同），用于区分「换筛选」和「换队列」
  function sameQueueTab(a, b) {
    const tab = value => new URLSearchParams(String(value).split("?")[1] || "").get("tab");
    return Boolean(a && b) && tab(a) === tab(b);
  }

  function enteredAt(item, snapshot) { return QueueSelection.enteredAt(item, snapshot); }
  // ---- 入队延迟自适应：记录每次「创建→入队」的真实延迟，用中位数决定连发时刻 ----
  const LAG_KEY = "grab-assistant-queue-lags-v1";
  function recordQueueLag(item) {
    try {
      const created = Date.parse(item?.createdAt || "");
      const queued = Date.parse(item?.queuedAt || "");
      if (!Number.isFinite(created) || !Number.isFinite(queued)) return;
      const lag = queued - created;
      if (lag < -100 || lag > 6000) return;
      let lags = [];
      try { lags = JSON.parse(localStorage.getItem(LAG_KEY) || "[]") || []; } catch {}
      lags.push(Math.max(0, Math.round(lag)));
      lags = lags.slice(-8);
      localStorage.setItem(LAG_KEY, JSON.stringify(lags));
    } catch { /* 忽略 */ }
  }
  function grabAssistantLagDelays() {
    let lags = [];
    try { lags = JSON.parse(localStorage.getItem(LAG_KEY) || "[]") || []; } catch {}
    const usable = lags.filter(v => Number.isFinite(v) && v >= 0 && v <= 4000).sort((a, b) => a - b);
    const median = usable.length ? usable[Math.floor(usable.length / 2)] : 480;
    // 策略 C：12 发、每 60ms 一发，连续覆盖 0–660ms。
    // 对手窗口约 55ms，60ms 步长意味着几乎没有空隙（每段只空 5ms），
    // 入队延迟落在 0–660ms 内的单基本必中；再靠带 ID 事件兜底更晚的情况。
    // 实测「创建→入队」延迟跨 0–1573ms（10 个样本：0/433/483/486/510/555/821/936/1573）。
    // 连打是从队列事件起算的，要覆盖全部形态就必须铺满 0–1600ms。
    // 单子约 2–3 小时一张，27 发（27 枚令牌）22 分钟就能补回，完全可持续。
    const raw = Array.from({ length: 27 }, (_, i) => i * 60);
    const out = [];
    for (const value of raw) {
      const v = Math.max(0, Math.round(value));
      if (!out.length || v - out[out.length - 1] >= 60) out.push(v);
    }
    return out.slice(0, 27);
  }
  globalThis.grabAssistantLagDelays = grabAssistantLagDelays;

  // 守护判定的数据来源：轮询快照里「还没人接手」的单数。
  // 不为守护单独发 queue 查询——那会和 500ms 轮询撞在同一毫秒，破坏「查询间隔 >=20ms」不变式
  // （回归测试 test-flow 正是卡在这一条）。轮询每 500ms 就给一份快照，比 5 分钟一次的新查询更新鲜。
  let idleTicketCount = null;
  let lastGuardMode = null;

  function updatePending(state, snapshot) {
    // 每次页面加载都提示一次「监控已就绪」。不能用 latestAt 判断：
    // 刷新后恢复已见集合会把 latestAt 带回来，导致这个提示被跳过。
    const first = state.baselineNotified !== true;
    state.update(snapshot);
    // 守护只按「还没人接手」的单判定：已接手的单会一直留在需核对列表里（实测 check=3 全是 47/54 已接手的），
    // 按列表总数判会让守护永远开着，「队列空闲 → 来单直接连发」这条路一次都走不到。
    idleTicketCount = snapshot.items.filter(item => item && item.assignedAdminId == null).length;
    if (lastGuardMode !== (idleTicketCount > 0 ? "on" : "off")) void evaluateGuard();
    for (const item of snapshot.items) {
      const label = String(item?.ticketNo ?? item?.no ?? item?.number ?? item?.code ?? "").trim();
      if (label) {
        // 第一次看到这个工单时，把它出现那一刻的归属与可接状态记下来：
        // 这一单到底有没有资格抢、是不是进队列时就挂在别人名下，全靠这条记录判定。
        if (!state.apiSeenNumbers.has(label)) {
          const stamp = value => (value == null ? "-" : String(value).replace("2026-", "").replace("T", " ").replace("Z", ""));
          recordQueueLag(item);
          note("new-item", { ticketNo: label,
            text: ("claimable=" + String(item?.claimable) + " assigned=" + String(item?.assignedAdminId ?? "null") +
              " queued=" + stamp(item?.queuedAt) + " created=" + stamp(item?.createdAt) + " claimed=" + stamp(item?.claimedAt)).slice(0, 230) });
        }
        state.domKnownNumbers.add(label);
        state.domPendingNumbers.delete(label);
        state.domAwaitingFilter.delete(label);
        state.apiSeenNumbers.add(label);
      }
    }
    state.apiBaselineDone = true;
    // 页面直点已经处理过的工单，接口路径不再重复点击。
    for (const candidate of [...state.candidates.values()]) {
      if (state.directClicked.has(candidate.number)) {
        state.drop(candidate.id, "已发起接手，接口路径不再重复点击");
      }
    }
    persistPending(state);
    if (first) {
      state.baselineNotified = true;
      notify("监控已就绪，开始监控新入队工单。", "busy", "监控中");
    }
  }
  function notify(message, tone = "busy", title = globalThis.grabAssistantQueue.label) {
    globalThis.grabAssistantVerification?.notify?.(message, tone, title);
  }
  function releaseCandidate(candidate) {
    if (candidate.reserved && !candidate.attempted && lifecycle.alive()) {
      chrome.runtime.sendMessage({ action: "releaseTake", ticketNo: candidate.number }).catch(() => {});
      candidate.reserved = false;
    }
  }

  function isClaimAction(button) {
    const label = button.textContent.trim();
    return label === "接手" || (globalThis.grabAssistantQueue.tab === "review" && label === "通过并接单");
  }

  // MAIN世界只在这个经过行号、预约和队列校验的同步点击期间接管已知确认文案。
  function clickClaimAction(button, number) {
    if (button.grabAssistantApiEntry) { button.click(); return; }
    const attribute = "data-grab-assistant-review-claim";
    const review = globalThis.grabAssistantQueue.tab === "review" && button.textContent.trim() === "通过并接单";
    if (review) button.setAttribute(attribute, number);
    try { button.click(); }
    finally { if (review) button.removeAttribute(attribute); }
  }

  function takeButton(number) {
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return null;
    const matches = [];
    const sameNumber = node => (node.dataset?.ticketNo || node.textContent || "").trim() === number;
    for (const button of document.querySelectorAll("button")) {
      if (!isClaimAction(button) || button.matches(':disabled, [aria-disabled="true"]')) continue;
      if (REQUIRE_VISIBLE_BUTTON && !button.getClientRects().length) continue;
      let row = button.closest(ROW_SELECTOR);
      if (row && Array.from(row.querySelectorAll('.font-mono, [data-ticket-no], code')).filter(sameNumber).length === 1 &&
          Array.from(row.querySelectorAll('button')).filter(isClaimAction).length === 1) {
        matches.push(button);
        continue;
      }
      row = button.parentElement;
      for (let level = 0; row && level < 6; level++, row = row.parentElement) {
        const numbers = Array.from(row.querySelectorAll('.font-mono, [data-ticket-no], code')).filter(sameNumber);
        const actions = Array.from(row.querySelectorAll("button")).filter(isClaimAction);
        if (numbers.length === 1 && actions.length === 1 && actions[0] === button) {
          matches.push(button);
          break;
        }
        if (actions.length > 1) break;
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  // 卡片同时显示TP工单号和LD订单号时，只把工单号作为接手对象。
  // 没有网站工单标识的旧结构仍沿用“只有一个编号”的保守判断。
  function uniqueRowTicket(row, number) {
    const nodes = Array.from(row.querySelectorAll('.font-mono, [data-ticket-no], code'));
    const value = node => (node.dataset?.ticketNo || node.textContent || "").trim();
    const tickets = nodes.filter(node => node.dataset?.ticketNo || /^TP\d{12}$/.test(value(node)));
    const candidates = tickets.length ? tickets : nodes;
    return candidates.length === 1 && value(candidates[0]) === number;
  }

  // 页面已渲染新单但即时通知缺失时，直接唤醒同一个串行查单流程。
  // 仅首次出现且具有唯一可点击接手按钮的编号触发；不直接点击、不缩短限流等待。
  function checkForVisibleNewRows(state = current) {
    if (!state || !isCurrent(state) || state.latestAt === null || Date.now() < state.notBefore) return;
    let discovered = false;
    for (const node of document.querySelectorAll('.font-mono, [data-ticket-no], code')) {
      const number = (node.dataset?.ticketNo || node.textContent || "").trim();
      if (!number || number.length > 80 || state.directClicked.has(number)) continue;
      const known = state.domKnownNumbers.has(number);
      if (known && !state.domPendingNumbers.has(number)) continue;
      if (state.domAwaitingFilter.has(number) && !state.apiSeenNumbers.has(number)) continue;
      if (known && Date.now() - state.domDetectedAt.get(number) > MAX_AGE_MS) { state.domPendingNumbers.delete(number); continue; }
      const button = takeButton(number);
      if (!button) continue;
      let row = button.parentElement, unambiguous = false;
      for (let level = 0; row && level < 6; level++, row = row.parentElement) {
        const actions = Array.from(row.querySelectorAll("button")).filter(isClaimAction);
        if (actions.length > 1) break;
        if (actions.length === 1 && actions[0] === button && uniqueRowTicket(row, number)) { unambiguous = true; break; }
      }
      if (!unambiguous) continue;
      state.domKnownNumbers.add(number);
      const detectedAt = state.domDetectedAt.get(number) ?? Date.now();
      state.domDetectedAt.set(number, detectedAt);
      state.domPendingNumbers.add(number);
      if (!known) {
        state.domRetryCount = 0;
        note("dom-event", { ticketNo: number, reason: "页面出现新单，保留未处理目标" });
        persistPending(state);
      }
      if (state.opening || globalThis.grabAssistantVerification?.busy?.()) {
        if (!known) note("pending-wait", { ticketNo: number, reason: "当前验证未结束，保留第二单，空闲后立即重试" });
        continue;
      }
      // 先试页面直点：接口里从未出现过的编号才点，失败自动退回接口确认流程。
      if (DOM_DIRECT_CLICK && state.apiBaselineDone && !state.apiSeenNumbers.has(number)) {
        void domDirectClick(state, number, detectedAt).then(clicked => {
          if (!clicked) void refresh();
        });
        continue;
      }
      discovered = true;
    }
    if (discovered) void refresh();
  }

  // 页面直点：页面已经渲染出「接口里从未出现过」的工单，且只有这一行可点时直接接手，
  // 省掉一次接口往返。任一条件不满足就返回 false，由原流程（接口确认后再点）接手。
  async function domDirectClick(state, number, detectedAt) {
    if (state.opening) return false;
    state.opening = true;
    const work = domDirectClickNow(state, number, detectedAt);
    state.openingPromise = work;
    try { return await work; } finally { state.openingPromise = null; state.opening = false; if (state.resumeWanted) { state.resumeWanted = false; queueMicrotask(() => globalThis.grabAssistantResumePending()); } }
  }

  async function domDirectClickNow(state, number, detectedAt) {
    if (!DOM_DIRECT_CLICK || Date.now() < sharedNotBefore) return false;
    // 手里有预解验证码时不要再走 DOM 直点：页面直点会弹验证码框，现场识图要多花约 500ms。
    // 实测 09:00:43 那单就是因此把「已确认无人接手」的机会让给了对手。
    if (globalThis.grabAssistantHasWarm?.()) return false;
    // 连发风暴正在按 ID 铺栅格时绝不能再弹验证码框：现场识图要 500ms 以上，
    // 而且会把 stormShot 的发射节奏整个打断。
    if (globalThis.grabAssistantStormActive?.()) return false;
    if (!state.apiBaselineDone) return false;
    if (state.apiSeenNumbers.has(number) || state.directClicked.has(number)) return false;
    if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return false;
    if (globalThis.grabAssistantVerification?.busy?.()) return false;

    let reserved = false;
    try {
      reserved = await chrome.runtime.sendMessage({ action: "reserveTake", ticketNo: number });
    } catch {
      reserved = false;
    }
    if (!isCurrent(state) || Date.now() < state.notBefore) {
      if (reserved && lifecycle.alive()) chrome.runtime.sendMessage({ action: "releaseTake", ticketNo: number }).catch(() => {});
      return false;
    }
    if (!reserved) {
      note("reservation-denied", { ticketNo: number, reason: "后台未分配点击机会，可能该单已在其他标签页处理" });
      return false;
    }
    const release = () => {
      state.directClicked.delete(number);
      chrome.runtime.sendMessage({ action: "releaseTake", ticketNo: number }).catch(() => {});
    };
    // 预约等待期间页面可能已经变化，点击前再确认一次按钮还在。
    const button = takeButton(number);
    if (!button) {
      release();
      note("skipped", { ticketNo: number, reason: "接手按钮已消失，页面可能已刷新" });
      return false;
    }
    if (typeof globalThis.grabAssistantVerification?.arm !== "function" ||
        globalThis.grabAssistantVerification.arm(number, detectedAt) === false) {
      release();
      return false;
    }
    state.directClicked.add(number);
    state.domPendingNumbers.delete(number);
    state.seen.add(number);
    persistPending(state);
    clickClaimAction(button, number);
    state.lastOpenedAt = Date.now();
    state.lastOpenedTicket = number;
    note("opened", { ticketNo: number, elapsedMs: Date.now() - detectedAt,
      reason: "页面直点：接口未出现过的新单，省去接口确认" });
    console.log("[" + globalThis.grabAssistantQueue.label + "] 页面直点已打开接手验证：", number);
    return true;
  }

  function isCurrent(state) {
    if (!lifecycle.alive()) return false;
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
      // 只写运行记录，不弹提醒：等按钮时弹提示框会占用渲染时间。
      note("row-wait", { ticketNo: state.pending.number, reason: "已发现新单，等待页面出现可点击的接手按钮" });
    }
    state.timer = setTimeout(() => {
      if (!isCurrent(state)) { stopWaitingForTarget(state); return; }
      const target = activeTarget(state);
      if (!target) { stopWaitingForTarget(state); return; }
      // 目标行渲染后直接尝试接手，不再多查一次队列。
      if (takeAction(target)) {
        stopWaitingForTarget(state);
        void openVerification(state);
      } else waitForTarget(state);
    }, RETRY_MS);
  }

  async function openVerification(state) {
    if (state.opening || !state.apiBaselineDone || Date.now() < state.notBefore) return;
    state.opening = true;
    const work = openVerificationNow(state);
    state.openingPromise = work;
    try { await work; } finally { state.openingPromise = null; state.opening = false; if (state.resumeWanted) { state.resumeWanted = false; queueMicrotask(() => globalThis.grabAssistantResumePending()); } }
  }

  function takeAction(target) {
    return takeButton(target.number) || globalThis.grabAssistantApiClaimAction?.(target) || null;
  }

  async function openVerificationNow(state) {
    const target = activeTarget(state);
    if (!target) { stopWaitingForTarget(state); return; }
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
    if (!takeAction(target)) {
      waitForTarget(state);
      return;
    }

    if (!target.reserved) {
      try {
        target.reserved = await chrome.runtime.sendMessage({
          action: "reserveTake",
          ticketNo: target.number,
          ticketId: /^[1-9]\d{0,15}$/.test(String(target.id)) ? String(target.id) : undefined
        });
      } catch {
        target.reserved = false;
      }
      if (!isCurrent(state) || Date.now() < state.notBefore) { releaseCandidate(target); return; }
      if (!target.reserved) {
        note("reservation-denied", { ticketNo: target.number, reason: "后台未分配点击机会，可能该单已在其他标签页处理" });
        state.drop(target.id, "该工单已由其他标签页处理，不重复点击");
        return;
      }
    }

    if (activeTarget(state) !== target) return;
    const button = takeAction(target);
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
    if (// 端到端计时的起点：页面发现新单的时刻，没有则用接口快照时刻。
    globalThis.grabAssistantVerification.arm(target.number, state.domDetectedAt.get(target.number) || target.observedAt || 0, button.grabAssistantApiEntry ? { apiTicketId: String(target.id) } : null) === false) {
      if (!target.loggedBusy) {
        target.loggedBusy = true;
        note("busy", { ticketNo: target.number, reason: "上一单仍在验证中，保留新单等待" });
      }
      waitForTarget(state);
      return;
    }
    state.attempted(target);
    state.directClicked.add(target.number);
    state.domPendingNumbers.delete(target.number);
    persistPending(state);
    clickClaimAction(button, target.number);
    state.lastOpenedAt = Date.now();
    state.lastOpenedTicket = target.number;
    const detectedAt = state.domDetectedAt.get(target.number);
    note("opened", { ticketNo: target.number,
      elapsedMs: Date.now() - (detectedAt ?? target.observedAt),
      reason: button.grabAssistantApiEntry ? "接口确认新单至直接发起接单（无需列表按钮）" : detectedAt == null ? "接口发现新单至接手按钮点击" : "页面发现新单至接手按钮点击" });
    state.domDetectedAt.delete(target.number);
    console.log("[" + globalThis.grabAssistantQueue.label + "] 已打开接手验证：", target.number);
    const next = activeTarget(state);
    if (next) {
      next.waitingOnDialog = true;
      next.deadline = Infinity;
      waitForTarget(state);
    }
  }

  globalThis.grabAssistantResumePending = function () {
    const state = current;
    if (!state || !isCurrent(state) || !state.apiBaselineDone || Date.now() < state.notBefore || globalThis.grabAssistantVerification?.busy?.()) return;
    if (state.opening) { state.resumeWanted = true; return; }
    const target = activeTarget(state);
    if (target && takeAction(target)) {
      stopWaitingForTarget(state);
      void openVerification(state);
    } else checkForVisibleNewRows(state);
  };

  async function refresh() {
    pollStats.refreshes++;
    if (!lifecycle.alive()) { pollStats.stopped++; return; }
    polling.update();
    const endpoint = queueEndpoint();
    const queueChanged = endpoint !== (current?.endpoint ?? null);
    if (queueChanged) {
      const previous = current;
      const saved = persistPending(previous) || readPendingCheckpoint();
      stopWaitingForTarget(previous);
      if (previous) {
        for (const candidate of previous.candidates.values()) releaseCandidate(candidate);
        previous.candidates.clear();
        previous.pending = null;
        if (saved?.candidates?.length || saved?.dom?.length) note("pending-saved", { reason: "页面范围变更，保存未处理工单并在当前队列重新核对" });
      }
      clearTimeout(previous?.timer);
      current = endpoint ? Object.assign(new QueueSelection({
        maxAgeMs: MAX_AGE_MS, domWaitMs: DOM_WAIT_MS, baselineSince: baselineStart(), note, onDrop: releaseCandidate
      }), {
        endpoint, failures: 0, notBefore: sharedNotBefore,
        lastAttemptAt: null, lastSuccessAt: null, baselineCount: null,
        lastOpenedAt: null, lastOpenedTicket: "", error: sharedNotBefore > Date.now() ? "throttled" : "",
        domKnownNumbers: new Set(), domDetectedAt: new Map(), domPendingNumbers: new Set(), domRetryCount: 0,
        opening: false, resumeWanted: false, domAwaitingFilter: new Set(),
        // 接口里出现过的所有编号：直点只针对从未出现过的，避免点到启动基线的老单
        apiSeenNumbers: new Set(),
        // 已经由页面直点处理过的编号：接口路径不再重复点击
        directClicked: new Set(),
        // 至少成功拿到过一次接口快照后才允许直点，否则无法区分新单和老单
        apiBaselineDone: false
      }) : null;
      // 同一个队列只是切换了分类筛选（cat）：保留已见集合和基线，
      // 否则每次换筛选都会把队列里现有的单子重新当成启动基线跳过。
      if (current && previous && previous.latestAt !== null && sameQueueTab(previous.endpoint, endpoint)) {
        for (const id of previous.seen) current.seen.add(id);
        current.latestAt = previous.latestAt;
        current.apiSeenNumbers = new Set(previous.apiSeenNumbers);
        current.directClicked = new Set(previous.directClicked);
        current.apiBaselineDone = false;
      }
      if (current) restorePending(current, saved, previous?.openingPromise);
    }
    if (!current || queueChanged) publishMonitorStatus();
    if (!current) { pollStats.noState++; return; }
    const nextQueryAt = Math.max(current.notBefore, current.lastAttemptAt == null ? 0 : current.lastAttemptAt + QUERY_MIN_GAP_MS);
    if (Date.now() < nextQueryAt) {
      pollStats.gated++; pollStats.lastGatedMs = nextQueryAt - Date.now();
      clearTimeout(current.timer);
      current.timer = setTimeout(refresh, Math.min(2147483647, nextQueryAt - Date.now()));
      return;
    }
    if (checking) {
      pollStats.busy++; pollStats.lastBusyAt = Date.now();
      refreshQueued = true;
      return;
    }

    const state = current;
    // 查询在途期间继续监听已确认目标；按钮出现时不必等这次HTTP返回。
    clearTimeout(state.timer);
    checking = true;
    state.lastAttemptAt = Date.now();
    polling.queried();
    try {
      if (state.recoveryReady) {
        await state.recoveryReady;
        state.recoveryReady = null;
        if (!isCurrent(state)) return;
      }
      pollStats.fetches++; pollStats.lastFetchAt = Date.now();
      const snapshot = await fetchQueue(state.endpoint);
      pollStats.lastFetchMs = Date.now() - pollStats.lastFetchAt;
      if (!isCurrent(state)) return;
      if (snapshot.error) {
        pollStats.fetchErrors++; pollStats.lastError = String(snapshot.error);
        const changed = state.error !== snapshot.error;
        state.error = snapshot.error;
        let wait;
        if (snapshot.error === "throttled") {
          // 只有网站明确要求限流时才长退避，其余失败不该拖慢抢单。
          wait = Math.max(1000, snapshot.retryAfter || 2000);
        } else if (["login", "permission"].includes(snapshot.error)) {
          wait = 30000;
        } else if (state.quickRetried !== true) {
          // 超时/网络抖动：立即重试一次，不等轮询。实测正常查询 35ms，抖动一次就能恢复。
          state.quickRetried = true;
          wait = QUICK_RETRY_MS;
        } else {
          // 连续失败才进入退避，避免偶发卡顿后长时间不查单。
          state.quickRetried = false;
          wait = Math.min(3000, RETRY_MS * 2 ** Math.min(state.failures++, 2));
        }
        state.notBefore = Date.now() + wait;
        if (snapshot.error === "throttled") rememberCooldown(state.notBefore);
        note("query-failed", { reason: snapshot.error, text: "等待 " + wait + " 毫秒后再查询" });
        if (changed) {
          const messages = {
            throttled: "网站限流，按网站要求暂停查询后重试。",
            login: "需要重新登录，自动接手暂时停止。",
            permission: "当前账号没有队列访问权限。",
            timeout: "查询超时，正在立即重试。",
            network: "网络抖动，正在立即重试。"
          };
          // 超时/抖动只是内部重试，不用提示框打断，避免遮住关键状态。
          if (!["timeout", "network"].includes(snapshot.error)) {
            notify(messages[snapshot.error] || "队列查询失败，稍后自动重试。", "notice", "监控暂停");
          }
        }
        state.timer = setTimeout(refresh, Math.min(2147483647, wait));
        return;
      }
      if (Date.now() < sharedNotBefore) {
        rememberCooldown(sharedNotBefore, false);
        return;
      }
      state.notBefore = 0;
      state.failures = 0;
      state.quickRetried = false;
      state.error = "";
      state.lastSuccessAt = snapshot.receivedAt;
      rememberSnapshotAt();
      if (state.latestAt === null) state.baselineCount = snapshot.items.length;
      updatePending(state, snapshot);
      // 先走点击路径，DOM 探测和失联检测放到后面：全页找编号、遍历按钮很慢，
      // 不能挡在「点击接手」前面。
      await openVerification(state);
      setTimeout(() => {
        if (isCurrent(state) && DOM_DETECTION) checkForVisibleNewRows(state);
      }, 0);
      // 页面可能先于队列接口更新：仅为真实新行补查两次，之后恢复原有轮询。
      if (state.domPendingNumbers.size && state.domRetryCount < 2) {
        clearTimeout(state.timer);
        state.domRetryCount++;
        state.timer = setTimeout(refresh, 200 * state.domRetryCount);
      } else if (Date.now() < burstUntil && !state.opening) {
        // 队列事件后的追击窗口：列表可能还在写，隔 120ms 再查一次，直到看见新单。
        clearTimeout(state.timer);
        state.timer = setTimeout(refresh, EVENT_BURST_GAP_MS);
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

  // 接单接口的限流可能只显示在页面提示中；同样暂停后续自动接手。
  globalThis.grabAssistantPauseClaims = function (message) {
    const state = current;
    if (!state || !isCurrent(state)) return;
    const text = String(message || "");
    const match = text.match(/(\d+(?:\.\d+)?)\s*(毫秒|秒|分钟)/);
    const explicit = match ? Number(match[1]) * (match[2] === "分钟" ? 60000 : match[2] === "秒" ? 1000 : 1) : NaN;
    const count = state.claimBackoffCount || 0;
    const wait = Number.isFinite(explicit) ? Math.max(1000, explicit) : 60000 * 2 ** Math.min(count, 2);
    state.claimBackoffCount = count + 1;
    state.notBefore = Math.max(state.notBefore, Date.now() + wait);
    rememberCooldown(state.notBefore);
    state.error = "throttled";
    stopWaitingForTarget(state);
    clearTimeout(state.timer);
    state.timer = setTimeout(refresh, Math.min(2147483647, state.notBefore - Date.now()));
    note("claim-throttled", { reason: text.slice(0, 120), text: "暂停自动接手 " + wait + " 毫秒" });
    publishMonitorStatus();
  };
  globalThis.grabAssistantClaimPaused = () => Boolean(current && Date.now() < current.notBefore);
  globalThis.grabAssistantClaimConfirmed = () => { if (current) current.claimBackoffCount = 0; };

  function monitorStatus() {
    const endpoint = queueEndpoint();
    if (!endpoint) {
      return { status: new URL(location.href).pathname === "/admin/login" ? "login" : "inactive", contentVersion: globalThis.grabAssistantQueue.version };
    }
    if (!current || current.endpoint !== endpoint) {
      return { status: "starting", contentVersion: globalThis.grabAssistantQueue.version };
    }
    return {
      status: current.error || (current.latestAt === null ? "starting" : "watching"),
      tab: new URL(location.href).searchParams.get("tab"),
      lastAttemptAt: current.error ? null : current.lastAttemptAt,
      lastSuccessAt: current.lastSuccessAt,
      baselineCount: current.baselineCount,
      contentVersion: globalThis.grabAssistantQueue.version,
      verificationBusy: Boolean(globalThis.grabAssistantVerification?.busy?.()),
      blockingDialog: Boolean(document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')),
      pollingMode: polling.status().mode,
      lastPollWakeAt: polling.status().lastWakeAt,
      queueCount: current.stats.total,
      unassignedCount: current.stats.unassigned,
      pendingCount: current.candidates.size,
      nextAttemptAt: current.notBefore || null,
      lastOpenedAt: current.lastOpenedAt,
      lastOpenedTicket: current.lastOpenedTicket
    };
  }

  function publishMonitorStatus() {
    if (!lifecycle.alive()) return;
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
  lifecycle.subscribe(chrome.runtime.onConnect, port => {
    if (port.name !== "queue-monitor-status") return;
    const report = monitorStatus();
    if (monitorPorts.size === 0) publishedStatus = JSON.stringify(report);
    try {
      port.postMessage(report);
      monitorPorts.add(port);
      const removeDisconnect = lifecycle.subscribe(port.onDisconnect, () => {
        monitorPorts.delete(port);
        removeDisconnect();
      });
    } catch {
      monitorPorts.delete(port);
    }
  });

  lifecycle.subscribe(chrome.runtime.onMessage, (message, sender, respond) => {
    if (message?.action === "getMonitorStatus") respond(monitorStatus());
  });

  // 页面变更频繁时合并扫描：窗口内的第一次立即扫，其余合并到窗口末尾，
  // 避免每次重渲染都全页找一遍接手按钮。
  let lastDomScanAt = 0;
  let domScanTimer = null;
  // 真正新增的工单或启用的按钮直接扫描，不经过后台页可能被拉长的计时器。
  // 提示文字、倒计时和样式变动仍合并，避免自有提示触发全页忙循环。
  function priorityRowMutation(record) {
    const node = record.target?.nodeType === 3 ? record.target.parentElement : record.target;
    const inRow = Boolean(node?.closest?.(ROW_SELECTOR));
    if (record.type === "attributes") {
      return inRow && ["disabled", "aria-disabled", "hidden", "data-ticket-no"].includes(record.attributeName);
    }
    if (record.type === "characterData") return inRow;
    if (record.type !== "childList") return false;
    if (inRow && record.addedNodes?.length) return true;
    return Array.from(record.addedNodes || []).some(added =>
      added.nodeType === 1 && (added.matches?.(ROW_SELECTOR) || added.querySelector?.(ROW_SELECTOR)));
  }
  function scheduleDomScan(records = []) {
    if (!DOM_DETECTION) return;
    const now = Date.now();
    if (records.some(priorityRowMutation)) {
      clearTimeout(domScanTimer);
      domScanTimer = null;
      lastDomScanAt = now;
      checkForVisibleNewRows();
      return;
    }
    const elapsed = now - lastDomScanAt;
    if (elapsed >= DOM_SCAN_WINDOW_MS) {
      lastDomScanAt = now;
      checkForVisibleNewRows();
      return;
    }
    if (domScanTimer) return;
    domScanTimer = setTimeout(() => {
      domScanTimer = null;
      lastDomScanAt = Date.now();
      checkForVisibleNewRows();
    }, DOM_SCAN_WINDOW_MS - elapsed);
  }
  const newOrderObserver = lifecycle.observe(scheduleDomScan);
  newOrderObserver.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["disabled", "aria-disabled", "class", "style", "hidden", "data-ticket-no"]
  });

  lifecycle.listen(window, "message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.grabAssistant === "live-signal-" + globalThis.grabAssistantQueue.tab) {
      const id = event.data.ticketId;
      if (/^[1-9]\d{0,15}$/.test(String(id))) {
        liveHints.set(String(id), { at: Date.now(), kind: String(event.data.kind || ""), author: event.data.author ?? null });
        if (liveHints.size > 40) liveHints.delete(liveHints.keys().next().value);
        const now = Date.now();
        // 聊天类事件很密，20 秒记一条足够定位，也不会把接单记录挤出活动日志。
        if (now - lastLiveSignalNoteAt >= 20000) {
          lastLiveSignalNoteAt = now;
          note("live-signal", { text: String(event.data.kind || "") + " ID=" + id });
        }
        // 带 ID 的实时事件就是竞争起点：实测对方在拿到 ID 后 39–64ms 就完成接手。
        // 所以这里立刻按 ID 提交（不等列表），同时照常查一次列表作为兜底。
        const state = current;
        // 页面刚加载的几秒内收到的事件可能是 SSE 重放的历史事件，按 ID 提交必然 409，直接忽略。
        const fresh = Date.now() - pageLoadAt() > 4000;
        if (fresh && state && state.apiBaselineDone && !state.apiSeenNumbers.has(String(id))) {
          const key = String(id);
          // 这条事件带 ID 且这个 ID 从没在接口里出现过 —— 它极可能就是下一张单（实测早于 queue 事件 13 秒）。
          // 先按「创建时刻 + 0–1573ms 分布」预置一串连发；claim 的 404 是免费的，等待期间不花验证码。
          globalThis.grabAssistantPreArm?.(key);
          void refresh();
        }
      }
      return;
    }
    if (event.data?.grabAssistant === "queue-event-" + globalThis.grabAssistantQueue.tab) {
      // 同一批事件常常连着来好几条，1 秒内只记一次，避免把运行记录挤满。
      const now = Date.now();
      if (now - lastQueueEventNoteAt >= 1000) {
        lastQueueEventNoteAt = now;
        // 记录推送事件自带的工单 ID：若与接口 ID 一致，就能在事件到达时直接发起接单，
        // 省掉一次队列查询往返（约 500 毫秒）。
        const eventId = event.data?.ticketId;
        note("queue-event", /^[1-9]\d{0,15}$/.test(String(eventId)) ? { text: "事件ID=" + eventId } : { text: "事件无ID" });
      }
      // 窗口不叠加：一次事件只给 1.6 秒，事件再密也不会把查询一直顶在 8 次/秒。
      if (Date.now() >= burstUntil) burstUntil = Date.now() + EVENT_BURST_MS;
      // 备弹不再无条件触发：只由真正要开火的两条路（entryStorm / preArm）自己备，
      // 否则每次队列事件、每次页面重载都会白取 3 张题（实测 19:34–19:46 就这样烧了 9 次取题额度）。
      // 守护关闭时（队列里没有空闲单）先走「盯新单 + 按 ID 连发」：claim 的 404/409 免费，
      // 能把 20ms 的栅格铺满整个实测窗口，而不像 next 那样每一发都要烧一张题。
      if (globalThis.grabAssistantGuardMode?.() === "off" && Date.now() >= sharedNotBefore &&
          !globalThis.grabAssistantClaimPaused?.()) {
        // next 不抢跑：它每调用一次就消耗一张验证码（返回 {next:null} 也消耗），
        // 实测事件刚到就打 next，会把手里唯一的预解题打空，让随后的风暴全部变成空炮
        // （2026-12-11 20:05 就是这样丢的单）。改成风暴 250ms 还没命中再兜底。
        void Promise.resolve(globalThis.grabAssistantWatchEntry?.()).then(fired => {
          if (fired) {
            setTimeout(() => {
              if (!lifecycle.alive() || globalThis.grabAssistantClaimPaused?.()) return;
              if (!globalThis.grabAssistantStormActive?.()) return;   // 已经命中或已收兵
              // 池里少于 2 张就不打：next 每次调用都会消耗一张（返回 null 也消耗），
              // 绝不能让它把最后一张题用掉——20:05 丢单就是这么发生的。
              if ((globalThis.grabAssistantTokens?.().available ?? 0) < 8) return;
              if ((globalThis.grabAssistantWarmPool?.() ?? 0) < 2) return;
              void globalThis.grabAssistantClaimNext?.({ attempts: 2, gapMs: 70 });
            }, 250);
            return;
          }
          const delays = grabAssistantLagDelays();
          void globalThis.grabAssistantClaimNext?.({ delays: delays.slice(0, 4) });
        });
      }
      // 立刻走站点的「接下一单」：原子领单，24ms 往返，不等列表也不等ID。
      // 首轮通常因缺验证码被 428，等预取完成后会自动重试。
      // 「接下一单」已停用：它会把别人做过、后来放开的单也发下来，且在领取前无法甄别。
      // 现在只走「先查详情核实、再提交」的路径（见 claim-entry.js 的 grabAssistantHintClaim）。
      void refresh();
    }
  });
  lifecycle.listen(window, "pagehide", () => persistPending());
  lifecycle.listen(window.navigation, "currententrychange", refresh);
  lifecycle.listen(window, "popstate", refresh);
  // 页面刷新由人工负责：实时连接断了就手动刷新队列页。
  lifecycle.onStop(() => {
    persistPending();
    stopWaitingForTarget(current);
    clearTimeout(current?.timer);
    current = null;
    refreshQueued = false;
    if (rateChannel) { rateChannel.onmessage = null; rateChannel.close(); }
    for (const port of monitorPorts) { try { port.disconnect(); } catch {} }
    monitorPorts.clear();
  });
  const polling = globalThis.grabAssistantCreateQueuePolling({
    lifecycle, refresh, endpoint: queueEndpoint, changed: publishMonitorStatus, intervalMs: POLL_MS
  });
  // 只读诊断快照：轮询是否还在跑、被什么挡住、上次查询结果。
  globalThis.grabAssistantPollDiagnostics = function () {
    return {
      alive: lifecycle.alive(), intervalMs: POLL_MS, minGapMs: QUERY_MIN_GAP_MS, requestTimeoutMs: REQUEST_TIMEOUT_MS,
      uptimeMs: Date.now() - pollStats.startedAt,
      stats: { refreshes: pollStats.refreshes, stopped: pollStats.stopped, noState: pollStats.noState,
        gated: pollStats.gated, busy: pollStats.busy, fetches: pollStats.fetches, fetchErrors: pollStats.fetchErrors,
        lastError: pollStats.lastError, lastFetchMs: pollStats.lastFetchMs, lastGatedMs: pollStats.lastGatedMs,
        sinceFetchMs: pollStats.lastFetchAt ? Date.now() - pollStats.lastFetchAt : null,
        sinceBusyMs: pollStats.lastBusyAt ? Date.now() - pollStats.lastBusyAt : null },
      checking, refreshQueued,
      sharedNotBefore: sharedNotBefore, sharedCooldownLeftMs: Math.max(0, sharedNotBefore - Date.now()),
      state: current ? { endpoint: current.endpoint, error: current.error, failures: current.failures,
        notBeforeLeftMs: Math.max(0, current.notBefore - Date.now()), quickRetried: current.quickRetried === true,
        hasTimer: current.timer != null, lastSuccessAgoMs: current.lastSuccessAt ? Date.now() - current.lastSuccessAt : null,
        candidates: current.candidates.size, seen: current.seen.size } : null,
      polling: polling.status(),
      hints: [...liveHints.entries()].slice(-5).map(([id, value]) => ({ id, kind: value.kind, agoMs: Date.now() - value.at }))
    };
  };
  lifecycle.listen(window, "pageshow", event => { if (event.persisted) void refresh(); });
  // ---- 守护开关：每 5 分钟按「队列里有没有单」自动切换 ----
  //   队列里有没人接手的单 → 守护开启：只接无人接手 + 刚入队的单，不碰别人已接手的；
  //   队列里全是已接手的单 → 守护关闭：来单直接连发（已接手的单会一直留在列表里，不能按总数判）。
  const GUARD_KEY = "grab-assistant-claim-guard-v1";
  async function evaluateGuard() {
    if (!lifecycle.alive() || idleTicketCount == null) return;
    const mode = idleTicketCount > 0 ? "on" : "off";
    if (mode === lastGuardMode) return;
    lastGuardMode = mode;
    try { await chrome.storage.local.set({ [GUARD_KEY]: mode }); } catch {}
    note("guard-mode", { text: mode === "on"
      ? "队里有 " + idleTicketCount + " 张没人接手的单：守护开启（不抢已接手的）"
      : "队里没有空闲单：守护关闭（来单直接连发）" });
  }
  if (typeof lifecycle.setInterval === "function") lifecycle.setInterval(evaluateGuard, 300000);
  // 首次巡检要等冷却状态读出来再跑：冷却期间新开的页面不应发出任何请求。
  Promise.resolve(cooldownReady).then(evaluateGuard);
  Promise.resolve(cooldownReady).then(refresh);
  chrome.runtime.sendMessage({ action: "monitorReady", version: globalThis.grabAssistantQueue.version }).catch(() => {});
})();
