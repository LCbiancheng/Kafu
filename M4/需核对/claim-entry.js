"use strict";
// 与网站公开前端相同的按ID接单协议。仅由已校验的API新单候选调用。
(() => {
  const lifecycle = globalThis.grabAssistantLifecycle;
  if (!lifecycle?.alive()) return;
  const { setTimeout, clearTimeout } = lifecycle;
  let running = null;
  const tab = globalThis.grabAssistantQueue.tab;
  const note = (phase, target, fields = {}) => globalThis.grabAssistantRecord?.(phase, {
    ticketNo: target.number, elapsedMs: Math.max(0, Date.now() - target.observedAt), ...fields
  });
  const eligible = target => target && target.available !== false &&
    /^[1-9]\d{0,15}$/.test(String(target.id)) &&
    (target.hint === true || (/^TP\d{12}$/.test(String(target.number)) &&
      Number.isFinite(target.apiConfirmedAt) && Date.now() - target.apiConfirmedAt <= 8000)) &&
    globalThis.grabAssistantMatchesQueue() && !globalThis.grabAssistantClaimPaused?.() &&
    // 连发风暴进行中时，「普通接单」会把 running 占住，而 stormShot 一见 running 就收兵
    // （等于把自己正在铺的栅格当场拆掉），所以这里直接让路。
    !globalThis.grabAssistantStormActive?.();

  // 按实时事件带来的工单ID直接提交：实测对方在拿到ID后 39–64ms 就完成了接手
  // （正好一次接单往返），比等列表（晚几百毫秒）快一个数量级。
  // 失败时静默收尾并让列表路径继续，不给用户弹错误提示。
  // 按用户要求：只接「没人做过」的单 —— 当前无人接手，且刚刚入队（不是被放开的老单）。
  // 查详情不消耗验证码，所以用「免费核实」高频试探，只在符合条件的那一瞬间提交一次；
  // 这样既不碰别人的单，也不会因为间隔太久被别人抢走。
  const HINT_FRESH_MS = 5000;
  let hintChecking = false;
  globalThis.grabAssistantHasWarm = function () {
    const warm = readWarm();
    return Boolean(warm && Date.now() - warm.at < WARM_TTL_MS);
  };

  // 守护开关（存 chrome.storage.local，由 take.js 每 5 分钟按队列是否为空切换）：
  //   "on"  = 守护开启：只接「无人接手 + 刚入队」的单（当前默认策略）
  //   "off" = 守护关闭：来单直接抢，不再逐单核实（队列为空时使用）
  const GUARD_KEY = "grab-assistant-claim-guard-v1";
  let claimGuard = "off";
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      chrome.storage.local.get({ [GUARD_KEY]: "off" })
        .then(value => { claimGuard = value?.[GUARD_KEY] === "on" ? "on" : "off"; }).catch(() => {});
      chrome.storage.onChanged?.addListener((changes, area) => {
        if (area === "local" && changes?.[GUARD_KEY]) claimGuard = changes[GUARD_KEY].newValue === "on" ? "on" : "off";
      });
    }
  } catch { /* 非扩展环境（测试）忽略 */ }
  globalThis.grabAssistantGuardMode = () => claimGuard;

  // 快照已经核实过的目标：直接提交，不再查详情。
  // ---- 精确盯入队 + 按 ID 连发 ----
  // 队列事件比真正入队早 0–1600ms，且事件里没有工单 ID。这里的做法：
  //   1) /api/admin/tickets?limit=1 拿到刚创建（还没入队）的那张单的 ID —— 约 29ms；
  //   2) 立刻按这个 ID 开「连发风暴」（14ms 一发、并发 4、不入队就 404 免费）；
  //   3) 并行每 25ms 查一次详情核实「无人接手 + 刚入队」，核实通过后发的带题炮才有意义。
  // 关键：claim 在「未入队 / 已被接 / 已结束」时是 404/409/400，21–23ms，不消耗验证码，
  // 所以能把 14ms 的栅格铺满整个 0–1600ms 窗口，而不像 next 那样每发都要一张题。
  let watchingEntry = false;
  async function fetchJson(path) {
    try {
      const response = await fetch(path, { credentials: "same-origin", cache: "no-store",
        redirect: "error", headers: { Accept: "application/json" } });
      if (!response.ok) return null;
      return await response.json();
    } catch { return null; }
  }
  async function newestTicket() {
    const data = await fetchJson("/api/admin/tickets?limit=1");
    const list = (data && (data.items || data.data || data.tickets)) || [];
    return list[0] || null;
  }
  // ---- 最新单 ID 预热 ----
  // 队列事件不携带 ID，只能反查 tickets?limit=1（实测 34–39ms），加上事件本身比创建晚 24ms，
  // 风暴起跑时已经是入队后 136–158ms。浪费最大的不是那 39ms，而是「等事件」这段时间。
  // 这里在空闲时预热最新单 ID：created→queued 有 553/645ms 的慢入队单，
  // 预热能在那张单入队之前就把它握在手里，于是风暴可以从创建时刻起铺满全窗。
  // 只做缓存、不自动开火（自动开火放大了误打老单的风险），事件到达时命中缓存就省掉反查。
  let prewarmCache = null;                 // { id, createdAt, at }
  let prewarmAt = 0, prewarming = false;
  let prewarmGap = 50;                     // 极致高频轮询：独立于 SSE，50ms 探测一次（20 发/秒，2 核 2G 可承受）
  let prewarmFiredId = null;               // 轮询直发去重：同一 ID 只开火一次
  globalThis.grabAssistantPrewarm = async function () {
    if (prewarming || running || globalThis.grabAssistantStormActive?.() || watchingEntry) return;
    if (Date.now() - prewarmAt < prewarmGap) return;
    if (globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return;
    if (globalThis.grabAssistantMatchesQueue?.() === false) return;
    prewarmAt = Date.now();
    prewarming = true;
    try {
      const ticket = await newestTicket();
      if (!ticket) return;
      const id = String(ticket.id ?? "");
      const created = Date.parse(String(ticket.createdAt || ""));
      if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isFinite(created)) return;
      prewarmCache = { id, createdAt: created, at: Date.now() };
      // 镜像到 localStorage，供 MAIN 世界 sound.js 直发复用，省掉一次 35ms 反查。
      try { localStorage.setItem("grab-assistant-prewarm-cache-v1", JSON.stringify(prewarmCache)); } catch {}
      // 轮询直发：8 秒内创建的新单（且没为这个 ID 开过火），立刻按 ID 开火，不等 SSE。
      // SSE 广播有 +17~150ms 波动；轮询直发把「挽风」直提单的第一发稳定在 ~+100ms 内。
      if (Date.now() - created <= 8000 && id !== prewarmFiredId) {
        prewarmFiredId = id;
        globalThis.grabAssistantRecord?.("prewarm-fire", { queue: tab, ticketNo: "ID" + id,
          reason: "轮询探测到新单，直发", text: "创建后 " + (Date.now() - created) + "ms" });
        void globalThis.grabAssistantEntryStorm?.(id, { startedAt: Date.now(), reason: "轮询直发",
          status: String(ticket.status || "") });
      }
    } catch { /* 预热失败不影响接单 */ } finally { prewarming = false; }
  };
  // 只读诊断：预热缓存还在不在、多久之前取的、当前节流间隔。
  globalThis.grabAssistantPrewarmStatus = () => prewarmCache ? {
    id: prewarmCache.id,
    cacheAgeMs: Date.now() - prewarmCache.at,
    createdAgoMs: Date.now() - prewarmCache.createdAt,
    gapMs: prewarmGap
  } : null;
  globalThis.grabAssistantWatchEntry = async function (timeoutMs = 2600) {
    if (watchingEntry || running || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return false;
    if (globalThis.grabAssistantMatchesQueue?.() === false) return false;
    if (globalThis.grabAssistantStormActive?.()) return false;
    watchingEntry = true;
    const started = Date.now();
    try {
      // 预热命中（1.2 秒内见过这张单）：直接用缓存，省掉一次 34–39ms 的反查。
      // 慢入队单（created→queued 553/645ms）正是靠这一步，让风暴在入队前就起跑。
      let ticket = null;
      if (prewarmCache && Date.now() - prewarmCache.at < 1200 &&
          Date.now() - prewarmCache.createdAt < 3000) {
        ticket = { id: prewarmCache.id, createdAt: new Date(prewarmCache.createdAt).toISOString() };
      }
      if (!ticket) ticket = await newestTicket();
      if (!ticket || !/^[1-9]\d{0,15}$/.test(String(ticket.id))) return false;
      const id = String(ticket.id);
      // 只对「刚创建」的单开火。/api/admin/tickets 是归档视图，queuedAt 恒为 null，
      // 所以必须用 createdAt 判断新鲜度：否则每次队列事件/页面重载都会对着
      // 我们自己已经接手的上一张单再打 3 发（实测 19:34–19:46 白打了 9 发，全是 409）。
      const created = Date.parse(String(ticket.createdAt || ""));
      if (Number.isFinite(created) && Date.now() - created > 8000) {
        globalThis.grabAssistantRecord?.("entry-watch", { queue: tab, ticketNo: String(ticket.ticketNo || ("ID" + id)),
          reason: "最新单是 " + Math.round((Date.now() - created) / 1000) + " 秒前创建的，不是新单，不开火",
          text: "检测耗时 " + (Date.now() - started) + "ms" });
        return false;
      }
      // 已经在队列里（0-lag 单）：从「现在」起算，前几发立刻打出去。
      if (ticket.queuedAt) {
        globalThis.grabAssistantRecord?.("entry-watch", { queue: tab, ticketNo: String(ticket.ticketNo || ("ID" + id)),
          reason: "列表里已是入队状态，立即开火", text: "检测耗时 " + (Date.now() - started) + "ms" });
        return globalThis.grabAssistantEntryStorm?.(id, { startedAt: Date.now(), reason: "0-lag",
          status: String(ticket.status || "") }) || false;
      }
      // 还没入队：从「现在」起算铺满 0–1600ms；created→queued 的实测分布就是从创建时刻起算的。
      const fired = globalThis.grabAssistantEntryStorm?.(id, { startedAt: started, reason: "盯新单",
        status: String(ticket.status || "") }) || false;
      if (!fired) return false;
      // 核实循环只负责「该不该继续打」，命中与否由风暴自己判。
      while (Date.now() - started < timeoutMs && globalThis.grabAssistantStormActive?.()) {
        const detail = await fetchJson("/api/admin/tickets/" + id);
        if (detail?.queuedAt) {
          globalThis.grabAssistantRecord?.("entry-watch", { queue: tab, ticketNo: String(detail.ticketNo || ""),
            reason: "盯到入队", text: "检测耗时 " + (Date.now() - started) + "ms" });
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return false;
    } finally { watchingEntry = false; }
  };

  // ---- 提前嗅到 ID：把「创建时刻」算成我们自己的时钟，再按实测分布对齐连发 ----
  // 实测抓到过这样的序列：message 事件带 ID=1058 早于 queue 事件 13 秒。也就是说，
  // 对手还没开火时我们就已经知道要抢的是哪一号单。此时 claim 还是 404（免费），
  // 唯一要做的是把「创建→入队」那段 0–1573ms 的随机延迟用 14ms 栅格铺满。
  // 服务器时间用响应的 Date 头对齐，避免本机时钟偏移把整串连发整体推歪。
  let stormSkewMs = null;
  function noteSkew(response) {
    try {
      const header = response?.headers?.get?.("date");
      const server = header ? Date.parse(header) : NaN;
      if (Number.isFinite(server)) {
        const skew = server - Date.now();
        stormSkewMs = stormSkewMs == null ? skew : Math.round(stormSkewMs * 0.7 + skew * 0.3);
      }
    } catch {}
  }
  async function detailWithSkew(id) {
    try {
      const response = await fetch("/api/admin/tickets/" + id, { credentials: "same-origin", cache: "no-store",
        redirect: "error", headers: { Accept: "application/json" } });
      noteSkew(response);
      if (!response.ok) return null;
      return await response.json();
    } catch { return null; }
  }
  const preArmed = new Map();
  const probed = new Set();   // 每个 ID 只记一次 prearm-probe
  globalThis.grabAssistantPreArm = function (id, options = {}) {
    const key = String(id ?? "");
    if (!/^[1-9]\d{0,15}$/.test(key)) return false;
    if (storm && storm.id === key) return true;
    if (preArmed.has(key)) return true;
    if (running || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return false;
    if (globalThis.grabAssistantMatchesQueue?.() === false) return false;
    preArmed.set(key, Date.now());
    if (preArmed.size > 8) preArmed.delete(preArmed.keys().next().value);
    // 事件里带 ID 的那一刻顺手备弹：识图 40–70ms，正好和这段 20ms 轮询重叠。
    globalThis.grabAssistantArmCaptcha?.(3);
    const startedAt = Date.now();
    const timeoutMs = Math.max(2000, Math.min(30000, Number(options.timeoutMs) || 12000));
    const run = async () => {
      while (lifecycle.alive() && !globalThis.grabAssistantClaimPaused?.() && Date.now() - startedAt < timeoutMs) {
        if (storm && storm.id === key) return;
        const detail = await detailWithSkew(key);
        if (detail) {
          if (!probed.has(key)) {
            probed.add(key);
            globalThis.grabAssistantRecord?.("prearm-probe", { queue: tab, ticketNo: String(detail.ticketNo || ("ID" + key)),
              text: "assigned=" + String(detail.assignedAdminId) + " status=" + String(detail.status || "").slice(0, 18) +
                " queued=" + (detail.queuedAt ? "有" : "无") + " 嗅到后 " + (Date.now() - startedAt) + "ms" });
          }
          if (detail.assignedAdminId != null) {
            globalThis.grabAssistantRecord?.("prearm-skip", { queue: tab, ticketNo: String(detail.ticketNo || ("ID" + key)),
              reason: "嗅到的单已有负责人，按规则不抢" });
            return;
          }
          // createdAt 换算到本机时钟：startedAt + 分布，才是那 0–1573ms 的起点。
          const created = Date.parse(String(detail.createdAt || ""));
          const anchor = Number.isFinite(created) && stormSkewMs != null
            ? Math.max(startedAt - 2000, created - stormSkewMs) : Date.now();
          if (detail.queuedAt) {
            // 已入队但可能是被放开的老单：守护开启时只打刚入队的（与风暴内部的核实规则一致）。
            const queuedAt = Date.parse(String(detail.queuedAt));
            if (claimGuard === "on" && Number.isFinite(queuedAt) && Date.now() - queuedAt > HINT_FRESH_MS) {
              globalThis.grabAssistantRecord?.("prearm-skip", { queue: tab, ticketNo: String(detail.ticketNo || ("ID" + key)),
                reason: "嗅到的单不是刚入队的，按守护规则不抢" });
              return;
            }
            // 已经入队：从「现在」立刻开火，不再等。
            globalThis.grabAssistantRecord?.("prearm-fire", { queue: tab, ticketNo: String(detail.ticketNo || ("ID" + key)),
              reason: "嗅到的单已入队，立即连发", text: "嗅到→开火 " + (Date.now() - startedAt) + "ms" });
            void globalThis.grabAssistantEntryStorm?.(key, { startedAt: Date.now(), reason: "prearm 已入队",
              status: String(detail.status || "") });
            return;
          }
          globalThis.grabAssistantRecord?.("prearm-fire", { queue: tab, ticketNo: String(detail.ticketNo || ("ID" + key)),
            reason: "按创建时刻对齐连发", text: "嗅到→开火 " + (Date.now() - startedAt) + "ms，锚点偏差 " +
              (stormSkewMs == null ? "未知" : Math.round(anchor - startedAt) + "ms") });
          void globalThis.grabAssistantEntryStorm?.(key, { startedAt: anchor, reason: "prearm 对齐创建时刻",
            status: String(detail.status || "") });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    };
    void run();
    return true;
  };

  globalThis.grabAssistantClaimTarget = function (target) {
    if (running || !eligible(target)) return false;
    void start(target);
    return true;
  };

  // 同一张单的聊天消息会反复触发核实：5 分钟内只记一次，避免把接单记录挤出活动日志。
  const skipWorkedAt = new Map();
  function noteSkipWorked(detail, reason) {
    const key = String(detail?.ticketNo || detail?.id || "");
    const now = Date.now();
    if (now - (skipWorkedAt.get(key) || 0) < 300000) return;
    skipWorkedAt.set(key, now);
    if (skipWorkedAt.size > 120) skipWorkedAt.delete(skipWorkedAt.keys().next().value);
    globalThis.grabAssistantRecord?.("skip-worked", { queue: tab, ticketNo: key, reason,
      text: "assigned=" + String(detail?.assignedAdminId) });
  }

  globalThis.grabAssistantHintClaim = async function (id, options) {
    if (running || hintChecking || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return false;
    if (globalThis.grabAssistantStormActive?.()) return false;
    if (!/^[1-9]\d{0,15}$/.test(String(id))) return false;
    // 守护关闭：不查详情，拿到 ID 直接提交（省掉 41ms 核实）。
    if (claimGuard === "off") {
      const direct = { id: String(id), number: "ID" + String(id), observedAt: Date.now(),
        hint: true, available: true, apiConfirmedAt: Date.now() };
      void start(direct);
      return true;
    }
    const attempts = Math.max(1, Math.min(20, (options && options.attempts) || 12));
    const gapMs = Math.max(15, Math.min(150, (options && options.gapMs) || 30));
    hintChecking = true;
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        let detail = null;
        try {
          const response = await fetch("/api/admin/tickets/" + id, { credentials: "same-origin", cache: "no-store",
            redirect: "error", headers: { Accept: "application/json" } });
          if (response.ok) detail = await response.json();
        } catch { /* 查不到就重试 */ }
        if (detail) {
          if (detail.assignedAdminId != null) {
            noteSkipWorked(detail, "该单已有负责人，不抢");
            return false;
          }
          const raw = detail.queuedAt || detail.createdAt;
          const at = raw ? Date.parse(raw) : NaN;
          if (raw && Number.isFinite(at) && Date.now() - at > HINT_FRESH_MS) {
            noteSkipWorked(detail, "该单不是刚入队的，可能被人做过，不抢");
            return false;
          }
          if (raw && Number.isFinite(at)) {
            // 已经入队且没人接手：立刻提交（此时只剩一次接单往返）。
            const target = { id: String(detail.id), number: String(detail.ticketNo || ("ID" + id)),
              observedAt: Date.now(), hint: true, available: true, apiConfirmedAt: Date.now() };
            void start(target);
            return true;
          }
          // 还没入队（queuedAt 为空）：等它真正进队列，别提前提交白白浪费一发。
        }
        if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, gapMs));
      }
      return false;
    } finally { hintChecking = false; }
  };

  function live(job) { return lifecycle.alive() && running === job && job.href === location.href; }
  function close(job) {
    if (running !== job) return;
    running = null;
    for (const controller of job.controllers) controller.abort();
    job.controllers.clear();
    job.removeStop?.();
    job.root?.remove();
  }
  function showMessage(message) {
    globalThis.grabAssistantVerification?.notify?.(message, "notice", "接单结果");
  }

  // ---- 预解验证码 ----
  // 网站 /api/admin/captcha 返回 {id, image, expiresIn: 60}，题目按会话下发、与具体工单无关，
  // 所以可以在空闲时先取题、用同一套双轮交叉校验解好；接单时直接带上 captchaId/captchaAnswer，
  // 省掉「先被拒一次(约60ms) + 取题(约30ms) + 现场识别(约100ms)」三段等待。
  // 只用两轮都一致的结果；任何异常都退回原流程（先空提交→要求验证→取题识别）。
  const WARM_KEY = "grab-assistant-warm-captcha-v1";
  const WARM_TRY_KEY = "grab-assistant-warm-captcha-try-v1";
  const WARM_BLOCK_KEY = "grab-assistant-captcha-blocked-v1";
  const WARM_HISTORY_KEY = "grab-assistant-captcha-fetches-v1";
  const WARM_REFRESH_MS = 30_000;   // 已解好的题超过这个年龄就换一张，保证用时不超过 25 秒
  const WARM_TTL_MS = 55_000;       // 网站 expiresIn=60，留 5 秒余量（用满有效期，减少过期空窗）
  // 取验证码是全站最紧张的额度（60 次/10 分钟，按 IP 共享）。预解只能用其中一小部分：
  // 实测按 15 秒一张取题会把额度打满，触发 429「操作过于频繁」，而那时真正的接单验证码也取不到，
  // 整单直接失败。所以：45 秒一张，且 10 分钟内最多取 8 次，其余额度全部留给接单。
  // 取题节奏必须与预算一致：40 秒一张 = 15 次/10 分钟，正好用掉额度的四分之一，
  // 其余 45 次留给真正的接单验证码。若节奏快于预算，额度会先被耗尽然后长时间没有可用的题。
  const WARM_ATTEMPT_MS = 50_000;   // 与实测补充速率（约 1.2 次/分钟）匹配，避免轮换本身透支额度  // 常备轮换间隔：45 秒一张，TTL 55 秒
  // 额度硬上限：实测约 20 次/5 分钟就 429，一旦 429 就是 60 秒以上完全无法取题（接单能力归零），
  // 所以按 5 分钟窗口最多 12 次（轮换约 6–7 次 + 事件连打 4–5 次），留足余量绝不撞线。
  const WARM_BUDGET = 20;
  const WARM_WINDOW_MS = 300_000;   // 实测约 47 次/3 分钟才 429（惩罚 492 秒），取 20 次/5 分钟留足余量
  const WARM_TICK_MS = 8_000;
  let warmTimer = null, warming = false, lastWarmFailNoteAt = 0;

  // 弹药池：一张解好的题只够一发「接下一单」（返回 null 也消耗），但按 ID 的 claim 在
  // 「未入队 / 已被接 / 已结束」时根本不验码（服务端先查状态），同一张题可以反复用。
  // 所以连发风暴需要的是「多张备用 + 一张常用」：WARM_KEY 保留为主槽（运维命令与旧逻辑都读它），
  // POOL 用于事件到达时并行预解、给风暴备弹。
  const WARM_POOL_KEY = "grab-assistant-warm-pool-v1";
  const WARM_POOL_MAX = 6;
  function validWarm(value) {
    return Boolean(value) && typeof value.id === "string" && value.id.length > 0 &&
      typeof value.answer === "string" && value.answer && value.answer.length <= 10 &&
      Number.isFinite(value.at) && Date.now() - value.at <= WARM_TTL_MS;
  }
  function readPool() {
    try {
      const list = JSON.parse(localStorage.getItem(WARM_POOL_KEY) || "[]");
      const seen = new Set();
      const out = [];
      for (const value of Array.isArray(list) ? list : []) {
        if (!validWarm(value) || seen.has(value.id)) continue;
        seen.add(value.id);
        out.push(value);
      }
      return out;
    } catch { return []; }
  }
  function writePool(list) {
    const clean = (Array.isArray(list) ? list : []).filter(validWarm).slice(0, WARM_POOL_MAX);
    try {
      localStorage.setItem(WARM_POOL_KEY, JSON.stringify(clean));
      if (clean.length) localStorage.setItem(WARM_KEY, JSON.stringify(clean[0]));
      else localStorage.removeItem(WARM_KEY);
    } catch {}
  }
  function readWarm() {
    const pool = readPool();
    if (pool.length) return pool[0];
    try {
      const value = JSON.parse(localStorage.getItem(WARM_KEY) || "null");
      return validWarm(value) ? value : null;
    } catch { return null; }
  }
  function writeWarm(value) {
    if (!value) { writePool([]); return; }
    writePool([value, ...readPool().filter(item => item.id !== value.id)]);
  }
  // 用掉一张题（接单成功，或答题被作废）：只删这一张，其它备弹保留。
  function burnWarm(id) {
    if (id) writePool(readPool().filter(item => item.id !== id));
    try {
      const slot = JSON.parse(localStorage.getItem(WARM_KEY) || "null");
      if (slot && slot.id === id) localStorage.removeItem(WARM_KEY);
    } catch {}
  }
  // ---- 按 ID 连发风暴 ----
  // 依据（2026-12-10 在服务器上直接探测）：
  //   · POST /api/admin/tickets/{id}/claim 对「不存在 / 已被接 / 已结束」分别返回
  //     404 NOT_FOUND / 409 CONFLICT / 400 BAD_REQUEST，往返只有 21–23ms；
  //   · 服务端「先查工单状态、后验验证码」，所以没赶上的发不消耗预解验证码；
  //   · 成功领单是一次往返（62–66ms），但真正决定胜负的是「请求到达服务器的时刻」，
  //     对手稳定在入队后 46–55ms 完成，等价于他们的请求在入队后 0–10ms 就到达了。
  // 所以：把「按 ID 的 claim」按 14ms 间隔铺在入队时刻附近，并发发射、不等上一发响应。
  // 失败免费，成功立停；409 / 已结束 / 限流立即收兵。
  const STORM_GAP_MS = 31;
  const STORM_INFLIGHT = 4;
  const STORM_MAX_SHOTS = 30;
  const STORM_IMMEDIATE_MAX = 6;
  let storm = null;

  // 无洞均匀栅格，从 0 铺到 899ms（31ms × 30 发）。
  // 教训（2026-12-11 17:20 那单，被无感拿走）：旧表是 0,14,28 + 420–940，
  // 中间有 392ms 的空档；那单的「可接时刻」在创建后 ~237ms，正好掉进洞里，
  // 我们下一发排在 +420ms，比无感晚 90ms，直接丢单。
  // 现在改为全程均匀：最坏延迟 31ms，加上 35ms 往返，仍在对手 ~60ms 的完成时间内。
  // 起跑由 ID 预热保证（实测能比入队早 131ms 开火），所以把 0 也纳入栅格，
  // 不再单独给 0-lag 开小灶——第一发本来就是 0。
  function defaultStormOffsets() {
    const out = [];
    for (let t = 0; t <= 899; t += STORM_GAP_MS) out.push(t);
    return out;
  }
  // 额度不够时按「均匀抽稀」保留，而不是砍掉尾部：
  // 均匀栅格里每个格子的先验概率相同，砍尾会让后半段彻底失守；抽稀只是把最坏延迟从 20ms 抬到 40ms。
  function scaleOffsets(offsets, budget) {
    const list = (Array.isArray(offsets) ? offsets : []).filter(value => Number.isFinite(value) && value >= 0);
    const unique = [...new Set(list)].sort((a, b) => a - b);
    if (unique.length <= budget) return unique;
    const room = Math.max(1, budget);
    const out = [];
    for (let i = 0; i < room; i++) out.push(unique[Math.round(i * (unique.length - 1) / Math.max(1, room - 1))]);
    return [...new Set(out)].sort((a, b) => a - b);
  }
  globalThis.grabAssistantStormActive = () => Boolean(storm && !storm.stopped);

  function stormStop(reason) {
    const state = storm;
    if (!state || state.stopped) return;
    state.stopped = true;
    for (const timer of state.timers) clearTimeout(timer);
    state.timers.clear();
    globalThis.grabAssistantRecord?.("storm-stop", { queue: tab, ticketNo: state.label,
      reason, text: "发出 " + state.sent + " 发，跳过 " + state.skipped + " 发，成功 " + state.wins });
  }

  // 并行核实目标：不存在就一直打空炮（404 免费）；核实到已被接 / 已结束 / 不是刚入队就收兵。
  // 核实通过之前只发「空炮」——空炮在可接的那一瞬只会拿到 428，不会抢走任何单。
  async function verifyStormTarget(state) {
    for (let attempt = 0; attempt < 40 && state === storm && !state.stopped; attempt++) {
      const detail = await fetchJson("/api/admin/tickets/" + state.id);
      if (detail) {
        if (detail.assignedAdminId != null) { stormStop("核实：该单已有负责人"); return; }
        const raw = detail.queuedAt || detail.createdAt;
        const at = raw ? Date.parse(raw) : NaN;
        if (claimGuard === "on" && Number.isFinite(at) && Date.now() - at > HINT_FRESH_MS) {
          stormStop("核实：不是刚入队的单，按守护规则不抢");
          return;
        }
        state.number = String(detail.ticketNo || state.number || "");
        state.status = String(detail.status || "");
        // 起跑时状态未知只备了 1 张；这里确认是 PENDING_REVIEW 就补到 3 张
        // （/review 每发烧一张题）。armCaptcha 内部有 arming 上限，重复调用不会多备。
        if (state.status === "PENDING_REVIEW") globalThis.grabAssistantArmCaptcha?.(3);
        state.verified = true;
        globalThis.grabAssistantRecord?.("storm-verified", { queue: tab, ticketNo: state.label,
          text: "assigned=null queued=" + (detail.queuedAt ? "有" : "无") + " status=" + String(detail.status || "").slice(0, 20) });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }

  // A 探针：风暴期间观测详情里的 review.shots/minShots/status，定案「可审」门——
  // PENDING_REVIEW 单到底要等买家传几张截图（shots 是否要 >= minShots）、approve_take 能否免截图。
  // 只读 GET，不消耗验证码；状态变化才记，最多 8 条，避免刷爆活动日志。
  async function watchReview(state) {
    let lastKey = null, logged = 0;
    for (let attempt = 0; attempt < 30 && state === storm && !state.stopped; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 40));
      if (state !== storm || state.stopped) return;
      const detail = await fetchJson("/api/admin/tickets/" + state.id);
      if (!detail || !detail.review || typeof detail.review !== "object") continue;
      const shots = Number(detail.review.shots);
      const minShots = Number(detail.review.minShots);
      const rstatus = String(detail.review.status || "");
      const key = shots + "/" + minShots + "/" + rstatus;
      if (key === lastKey) continue;
      lastKey = key;
      if (logged++ < 8) {
        globalThis.grabAssistantRecord?.("review-probe", { queue: tab, ticketNo: state.label,
          text: "shots=" + shots + "/" + minShots + " review.status=" + rstatus +
            " ticket.status=" + String(detail.status || "").slice(0, 18) +
            " queued=" + (detail.queuedAt ? "有" : "无") +
            " 起跑后 " + (Date.now() - state.startedAt) + "ms" });
      }
    }
  }

  function stormImmediate(state, delay) {
    if (state !== storm || state.stopped) return;
    if (state.immediate >= STORM_IMMEDIATE_MAX) return;
    state.immediate++;
    const timer = setTimeout(() => { state.timers.delete(timer); void stormShot(state); }, Math.max(0, delay));
    state.timers.add(timer);
  }

  // ---- 连发自己的额度账本（与验证码令牌桶分开）----
  // 实测「约 47 次/3 分钟」才 429，且按 IP 计。基础轮询本身是 120 次/分钟却从不 429，
  // 说明限额不是对所有接口统一生效；为了「绝不撞限流」这条硬约束，这里独立记一笔账：
  // 任意 180 秒窗口内最多 30 发 claim POST，并把成功打出去的每一发都落盘（刷新页面也接着算）。
  const STORM_LEDGER_KEY = "grab-assistant-storm-ledger-v1";
  const STORM_WINDOW_MS = 180000;
  const STORM_WINDOW_CAP = 30;
  function stormLedger() {
    try {
      const list = JSON.parse(localStorage.getItem(STORM_LEDGER_KEY) || "[]");
      return (Array.isArray(list) ? list : []).filter(value => Number.isFinite(value) && Date.now() - value < STORM_WINDOW_MS);
    } catch { return []; }
  }
  function stormRoom() { return STORM_WINDOW_CAP - stormLedger().length; }
  function stormCharge() {
    try {
      const list = stormLedger();
      list.push(Date.now());
      localStorage.setItem(STORM_LEDGER_KEY, JSON.stringify(list.slice(-64)));
    } catch {}
  }
  globalThis.grabAssistantStormQuota = () => ({ room: stormRoom(), windowCap: STORM_WINDOW_CAP, windowMs: STORM_WINDOW_MS });

  async function stormShot(state) {
    if (state !== storm || state.stopped) return;
    if (running || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) { stormStop("已暂停"); return; }
    if (state.inflight >= STORM_INFLIGHT) { state.skipped++; return; }
    if (stormRoom() <= 0) { stormStop("本窗口连发额度已用完（保护限流）"); return; }
    stormCharge();
    // 需核对走 /claim；待审核走 /review + approve_take（与网站前端协议一致）。
    // 接口按「工单状态」选，不按标签页选。
    // 实测 2026-12-11 17:20：PENDING_REVIEW 状态的单打 /claim 一律 400「工单已经结束」，
    // 而对手用 /review + approve_take 在创建后 237ms 就接走了；我们 106ms 就出手却打错门。
    // 核实还没回来时先按 /claim 打（默认），一旦核实到 PENDING_REVIEW 立刻切 /review。
    const useReview = tab === "review" || state.status === "PENDING_REVIEW";
    const armed = readWarm();
    // /review 是「先验码」接口：每一发都消耗这张题——连 400「不在待审核状态」都烧，
    // 服务端先验码、验完才查状态。所以 /review 一发就立即作废这张题，让下一发取池里下一张；
    // 否则并发发都读同一张 pool[0]，第一发 400 就把唯一的题烧了，后面全 428。
    // （burnWarm 按 id 幂等，响应处理里再 burn 一次无副作用。）
    if (useReview && armed?.id) burnWarm(armed.id);
    // 空炮照样继续铺栅格（404 免费），但必须同时补弹：风暴整个窗口只有 1.6 秒，
    // 5 秒一次的常规轮换根本来不及，等 428 再解就必然输给对手的 46–55ms。
    if (!armed) void warmUp(true);
    // 用局部变量钉住这一发的编号与时刻：并发发射时读 state.sent/state.last 会被后发的覆盖，
    // 实测三发全被记成「#3」，标定数据直接废掉。
    const shotNo = ++state.sent;
    const shotAt = Date.now();
    const shotSince = shotAt - state.startedAt;
    state.inflight++;
    let response = null, payload = null, status = 0;
    const path = "/api/admin/tickets/" + state.id + (useReview ? "/review" : "/claim");
    const body = { ...(useReview ? { action: "approve_take" } : {}),
      ...(armed ? { captchaId: armed.id, captchaAnswer: armed.answer } : {}) };
    try {
      response = await fetch(path, {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body)
      });
      status = response.status;
      payload = await response.json().catch(() => null);
    } catch { status = -1; }
    state.inflight--;
    const rtt = Date.now() - shotAt;
    state.last = { status, at: shotAt, since: shotSince, ms: rtt, armed: Boolean(armed) };
    const code = String(payload?.code || "");
    // 探针必须先落盘、再判断是否收兵：2026-12-11 20:24 那单就因为在收兵后才处理响应，
    // 整场风暴的结果一条都没留下，事后无法定位。现在前 8 发无论风暴是否已停都会记录。
    if (shotNo <= 8) {
      globalThis.grabAssistantRecord?.("storm-probe", { queue: tab, ticketNo: state.label,
        text: "#" + shotNo + " +" + shotSince + "ms " + status + " " + (code || "-") +
          " rtt=" + rtt + "ms" + (armed ? " 带题" : " 空炮") + (useReview ? " 审核" : " 核对") });
    }
    if (state !== storm || state.stopped) return;
    // 只在「值得记」的结果上写一行，避免 30 发把活动日志刷爆。
    if (![404, -1].includes(status) && !(status === 400 && !code)) {
      globalThis.grabAssistantRecord?.("storm-shot", { queue: tab, ticketNo: state.label,
        text: "#" + shotNo + " +" + shotSince + "ms " + status + (code ? " " + code : "") +
          " " + String(payload?.error || "").slice(0, 40) });
    }
    if (status === 200) {
      if (armed?.id) burnWarm(armed.id);
      state.wins = 1;
      const got = payload?.next || payload?.ticket || payload || {};
      const ticketNo = String(got.ticketNo || got.no || state.number || state.label);
      globalThis.grabAssistantRecord?.("claim-next-ok", { queue: tab, ticketNo,
        reason: "按 ID 连发命中（第 " + shotNo + " 发，" + shotSince + "ms）", text: "id=" + state.id });
      stormStop("成功");
      globalThis.grabAssistantClaimConfirmed?.();
      globalThis.grabAssistantResumePending?.();
      try { chrome.runtime.sendMessage({ action: "claimConfirmed", ticketNo, ticketId: state.id }).catch(() => {}); } catch {}
      return;
    }
    if (status === 429 || status === 503) {
      const wait = retryWait(response, payload);
      globalThis.grabAssistantPauseClaims?.((wait / 1000).toFixed(1) + "秒后重试；" + String(payload?.error || "网站限流").slice(0, 60));
      stormStop("撞到限流，按 Retry-After 暂停");
      return;
    }
    if (status === 404 || code === "NOT_FOUND") return;                 // 还没建出来，按表继续
    if (status === 409 || code === "CONFLICT") { stormStop("已被别人接手"); return; }
    if (status === 400 && /结束/.test(String(payload?.error || ""))) {
      // 「工单已经结束，不能接手」有两种含义：真的结束了，或者**还没进需核对队列**。
      // 实测 17:20 那单就是后者：我们 23.045 因这句话收兵，而它 23.0 才刚变成可接，
      // 无感 23.2 拿走 —— 等于自己把炮停了。
      // 所以前 8 发绝不因这句话收兵，超过 8 发才认为是真结束（真结束最多白打 8 发）。
      if (shotNo < 8) return;
      stormStop("工单已结束");
      return;
    }
    if (code === "CAPTCHA_FAILED") {
      if (armed?.id) burnWarm(armed.id);
      globalThis.grabAssistantRecord?.("storm-captcha-failed", { queue: tab, ticketNo: state.label,
        text: "第 " + shotNo + " 发答错，换题立即补一发" });
      void warmUp(true);
      stormImmediate(state, 120);
      return;
    }
    if (code === "CAPTCHA_REQUIRED" || status === 428) {
      // 这一瞬网站已经认定「可接」——最有价值的一发。核实过就直接带题补，没核实先核实。
      globalThis.grabAssistantRecord?.("storm-captcha-required", { queue: tab, ticketNo: state.label,
        text: "第 " + shotNo + " 发撞到可接瞬间" + (armed ? "（带题）" : "（空炮）") });
      if (armed?.id) burnWarm(armed.id);
      void warmUp(true);
      stormImmediate(state, state.verified ? 50 : 120);
      return;
    }
    // 其余 400（还没进队列等）：继续按表打
  }

  globalThis.grabAssistantEntryStorm = function (id, options = {}) {
    const key = String(id ?? "");
    if (!/^[1-9]\d{0,15}$/.test(key)) return false;
    if (running || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return false;
    if (globalThis.grabAssistantMatchesQueue?.() === false) return false;
    if (storm && !storm.stopped && storm.id === key) return true;
    if (storm) stormStop("转向新目标 " + key);
    const startedAt = Number.isFinite(options.startedAt) ? options.startedAt : Date.now();
    const budget = Math.max(0, Math.min(STORM_MAX_SHOTS, stormRoom()));
    const schedule = scaleOffsets(
      Array.isArray(options.schedule) && options.schedule.length ? options.schedule : defaultStormOffsets(),
      budget);
    if (!schedule.length) return false;
    const state = storm = { id: key, label: "ID" + key, number: "", status: String(options.status || ""), startedAt, schedule,
      sent: 0, skipped: 0, inflight: 0, immediate: 0, wins: 0, stopped: false, verified: false,
      timers: new Set(), last: null };
    globalThis.grabAssistantRecord?.("storm-start", { queue: tab, ticketNo: state.label,
      reason: "按 ID 连发，" + schedule.length + " 发，" + String(options.reason || "").slice(0, 40),
      text: "schedule=" + schedule.slice(0, 10).join(",") + (schedule.length > 10 ? ",…" : "") +
        " status=" + (state.status || "-") });
    void verifyStormTarget(state);
    // A 探针：并行观测 review.shots/minShots/status 变化，定案"可审"门（只读 GET，不烧题）。
    void watchReview(state);
    // 事件触发的并行备弹：开火前把弹药池填满。
    // /claim 的 404/409/400 不烧题，只需首发有 1 张即可；备 3 张会把 1 vCPU 的 OCR 打满、
    // 拖慢首发（实测 32ms）并多耗令牌（把轮换从 50s 拖到 180s、题变过期）。
    // 所以只有明确 PENDING_REVIEW（/review 每发烧一张）才备 3 张，其余只备 1 张。
    globalThis.grabAssistantArmCaptcha?.(state.status === "PENDING_REVIEW" ? 3 : 1);
    for (const offset of schedule) {
      const wait = Math.max(0, startedAt + offset - Date.now());
      const timer = setTimeout(() => { state.timers.delete(timer); void stormShot(state); }, wait);
      state.timers.add(timer);
    }
    return true;
  };
  globalThis.grabAssistantStormStatus = () => storm ? {
    id: storm.id, sent: storm.sent, skipped: storm.skipped, inflight: storm.inflight,
    verified: storm.verified, stopped: storm.stopped, wins: storm.wins,
    startedAgoMs: Date.now() - storm.startedAt, schedule: storm.schedule.length,
    last: storm.last, pool: readPool().length
  } : null;

  function rememberFetch(at) {
    try {
      const list = JSON.parse(localStorage.getItem(WARM_HISTORY_KEY) || "[]");
      const recent = (Array.isArray(list) ? list : []).filter(value => Number.isFinite(value) && at - value < WARM_WINDOW_MS);
      recent.push(at);
      localStorage.setItem(WARM_HISTORY_KEY, JSON.stringify(recent));
      return recent.length;
    } catch { return 0; }
  }
  function recentFetches(windowMs) {
    try {
      const span = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : WARM_WINDOW_MS;
      const list = JSON.parse(localStorage.getItem(WARM_HISTORY_KEY) || "[]");
      return (Array.isArray(list) ? list : []).filter(value => Number.isFinite(value) && Date.now() - value < span).length;
    } catch { return 0; }
  }
  // 实测约 47 次/3 分钟撞线（惩罚 492 秒）。短窗口单独设一道更紧的闸：
  // 3 分钟内最多 26 次，避免「短时间连来几单 + 每单八发」叠出危险脉冲。
  const WARM_TOKEN_CAP = 45;        // 实测：桶满时约 45–50 次连打才 429
  const WARM_BURST_WINDOW_MS = 180000;
  const WARM_BURST_CAP = 34;   // 实测 47–48 次/3 分钟才 429；34 留 30% 余量，够放一整串 27 发
  function burstRoom() { return WARM_BURST_CAP - recentFetches(WARM_BURST_WINDOW_MS); }
  // ---- 动态令牌桶 ----
  // 实测：桶满时约 45–50 次连打才 429，惩罚 319–492 秒，补充速度未知（反推约 2–3 次/分钟）。
  // 这里不写死额度，而是维护一个会自我修正的桶：撞 429 就把容量和补充速度往下调，
  // 长时间不撞就慢慢调回来。每次开火前先扣令牌，余量不足就少打，绝不空打。
  const TOKEN_KEY = "grab-assistant-token-bucket-v1";
  let tokenState = null;
  function loadTokens() {
    if (tokenState) return tokenState;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || "null"); } catch {}
    // v2：按实测把补充速率从 2.5 修正为 1.2，旧版本存下来的值需要迁移。
    const VERSION = 2;
    tokenState = {
      v: VERSION,
      tokens: Number.isFinite(saved?.tokens) ? saved.tokens : 45,
      at: Number.isFinite(saved?.at) ? saved.at : Date.now(),
      // 实测：30 分钟内只有轮换在取题（1.33 次/分钟），令牌从 45 掉到 41，
      // 反推真实补充速率约 1.2 次/分钟；初始值按实测定，避免高估。
      rate: saved?.v === VERSION && Number.isFinite(saved?.rate) ? saved.rate : 1.2,
      capacity: saved?.v === VERSION && Number.isFinite(saved?.capacity) ? saved.capacity : 45,
      hits: Number.isFinite(saved?.hits) ? saved.hits : 0,
      last429: Number.isFinite(saved?.last429) ? saved.last429 : 0
    };
    return tokenState;
  }
  function saveTokens() { try { localStorage.setItem(TOKEN_KEY, JSON.stringify(tokenState)); } catch {} }
  function refillTokens() {
    const st = loadTokens();
    const now = Date.now();
    const minutes = Math.max(0, now - st.at) / 60000;
    if (minutes > 0) {
      // 超过 30 分钟没撞过 429，缓慢恢复补充速率（每次最多回 5%）。
      if (st.last429 && now - st.last429 > 1800000 && minutes > 1) {
        st.rate = Math.min(3.5, st.rate * 1.05);
        st.capacity = Math.min(50, st.capacity + 0.5);
        st.last429 = now;
      }
      st.tokens = Math.min(st.capacity, st.tokens + st.rate * minutes);
      st.at = now;
      saveTokens();
    }
    return st;
  }
  function tokensAvailable() { return Math.floor(refillTokens().tokens); }
  function consumeToken() {
    const st = refillTokens();
    if (st.tokens < 1) return false;
    st.tokens -= 1;
    st.at = Date.now();
    saveTokens();
    return true;
  }
  function penalizeTokens() {
    const st = refillTokens();
    st.capacity = Math.max(8, Math.round(st.capacity * 0.85));
    st.rate = Math.max(0.6, st.rate * 0.7);
    st.tokens = 0;
    st.at = Date.now();
    st.hits += 1;
    st.last429 = Date.now();
    saveTokens();
  }
  globalThis.grabAssistantTokens = () => ({ available: tokensAvailable(), capacity: Math.round(loadTokens().capacity), rate: Number(loadTokens().rate.toFixed(2)), hits: loadTokens().hits });
  async function fetchChallenge(timeoutMs = 3000) {
    // 每取一张题先扣一枚令牌；桶里没有就干脆不取（避免空打把额度推高）。
    if (!consumeToken()) throw new Error("令牌不足，暂不取题");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch("/api/admin/captcha", { method: "GET", credentials: "same-origin",
        cache: "no-store", redirect: "error", signal: controller.signal, headers: { Accept: "application/json" } });
      if (response.status === 429 || response.status === 503) {
        // 被限流：按网站要求停手，并把这段时间记下来，免得后面继续撞。
        const header = response.headers.get("Retry-After");
        let wait = Number(header) * 1000;
        if (!Number.isFinite(wait) || wait <= 0) {
          const body = await response.json().catch(() => null);
          const match = String(body?.error || "").match(/(\d+(?:\.\d+)?)\s*(毫秒|秒|分钟)/);
          wait = match ? Number(match[1]) * (match[2] === "分钟" ? 60000 : match[2] === "秒" ? 1000 : 1) : 60000;
        }
        wait = Math.max(5000, wait);
        penalizeTokens();
        try { localStorage.setItem(WARM_BLOCK_KEY, String(Date.now() + wait)); } catch {}
        globalThis.grabAssistantRecord?.("captcha-warm-blocked", { queue: tab,
          reason: "取验证码被网站限流，暂停预解，额度留给接单", text: "等待 " + Math.round(wait / 1000) + " 秒" });
        throw Error("取验证码被限流");
      }
      if (!response.ok) throw Error("取验证码失败 HTTP " + response.status);
      const body = await response.json();
      if (!body || typeof body.image !== "string" || !body.image) throw Error("验证码响应缺少图片");
      return body;
    } finally { clearTimeout(timer); }
  }
  // 预解验证码改为「事件触发、一次性」：定时预解会把 10 分钟额度烧光（实测约 15–20 次就 429），
  // 但队列事件每小时只有几次，事件一到就取题+识图，既把答案提前备好，也只花极少额度。
  const WARM_CAPTCHA = true;

  // 站点「接下一单」接口：POST /api/admin/queue/next {tab,cat} 原子领走队列里空闲的工单，
  // 不需要知道工单ID、不需要等列表出现（列表比事件晚几百毫秒）。实测往返仅 24ms。
  // 需要验证码时返回 428 CAPTCHA_REQUIRED，带上预取的答案重试即可。
  function waitForWarm(timeoutMs) {
    return new Promise(resolve => {
      const started = Date.now();
      const tick = () => {
        const ready = readWarm();
        if (ready && Date.now() - ready.at < WARM_TTL_MS) return resolve(ready);
        if (Date.now() - started >= timeoutMs) return resolve(null);
        setTimeout(tick, 20);
      };
      tick();
    });
  }
  globalThis.grabAssistantClaimNext = async function (options) {
    // 风暴在铺栅格时不要再开「接下一单」：两条路同时开火会互相掣肘，且 next 每发都要烧一张题。
    if (globalThis.grabAssistantStormActive?.()) return false;
    const maxAttempts = Math.max(1, Math.min(6, (options && options.attempts) || 1));
    const gapMs = Math.max(60, Math.min(400, (options && options.gapMs) || 120));
    // 第二发之后的间隔可单独指定（实测延迟双峰：0ms 与 480ms，第三发要落到 ~1000ms）。
    const laterGapMs = Math.max(60, Math.min(1500, (options && options.secondGapMs) || gapMs));
    const lastGapMs = Math.max(60, Math.min(1500, (options && options.thirdGapMs) || laterGapMs));
    // 也可以直接给一串绝对时刻（毫秒，相对第一发），由 take.js 用实测入队延迟算出。
    // 按「桶里还剩多少」自动缩放连发数量：余量足就全押，余量少就只打最关键的几发。
    // 实测桶容量约 45–50 次，补充约 2–3 次/分钟；这里按 10 分钟窗口估算余量。
    // 能打几发完全由桶里余额决定：永远留 2 枚给「下一单」，其余尽量多打。
    // 底仓 8 枚：必须优先保证轮换能解出一张预解验证码。
    // 实测把令牌打到 3 枚时，没有预解 → DOM 直点 → 现取现解 → 提交 232ms → 必输。
    const scale = Math.max(0, Math.min(27, tokensAvailable() - 8));
    // 没给时刻表时按 attempts/gapMs 自己铺一串：旧代码在这里写错成 `delays = null → return false`，
    // 于是 `grabAssistantWatchEntry` 里 `{attempts:2, gapMs:60}` 的每一次调用都是空转（盯入队的实际死因）。
    const requested = Array.isArray(options && options.delays) && options.delays.length
      ? options.delays.map(v => Math.max(0, Math.min(3000, Number(v) || 0)))
      : Array.from({ length: maxAttempts }, (_, i) => i * gapMs);
    const delays = scale > 0 ? requested.slice(0, scale) : [];
    if (!delays.length) return false;
    const total = delays.length;
    if (running || globalThis.grabAssistantClaimPaused?.() || !lifecycle.alive()) return false;
    if (globalThis.grabAssistantMatchesQueue?.() === false) return false;
    // ---- 验证码流水线 ----
    // 串行时「取题 30ms + 识图 40–70ms」全挡在两发之间，节奏 ~100ms，而对手窗口只有 ~50ms。
    // 这里提前并行备 3 张，开火时只等网络往返，把两发间隔压到 40–50ms。
    const pipeline = [];
    const pipelineDepth = total >= 6 ? 3 : 0;
    const produceWarm = async () => {
      try {
        const challenge = await fetchChallenge();
        const solved = await globalThis.grabAssistantSolveCaptcha?.(challenge, 2500);
        if (!solved || solved.answer == null) return null;
        const answer = String(solved.answer).trim();
        if (!answer || answer.length > 10) return null;
        return { id: String(challenge.id), answer, at: Date.now() };
      } catch { return null; }
    };
    const refillPipeline = () => {
      while (pipelineDepth && pipeline.length < pipelineDepth) pipeline.push(produceWarm());
    };
    const takePipelined = async () => {
      if (!pipelineDepth || !pipeline.length) return null;
      const first = pipeline.shift();
      refillPipeline();
      return first;
    };
    refillPipeline();
    try {
    for (let attempt = 0; attempt < total; attempt++) {
      // 每一发都必须带新鲜验证码：优先用流水线里已经解好的，没有就现解（约 80–120ms）。
      let armed = pipelineDepth ? (readWarm() || await takePipelined()) : readWarm();
      if (!armed) {
        // 额度已用尽就不要空等：硬打只会吃 428，还可能把额度继续推高。
        if (recentFetches() >= WARM_BUDGET || burstRoom() <= 0) return false;
        armed = await waitForWarm(gapMs + 500);
        // 一次取题/识图失败不该让整串连打中断（实测就这样只跑了 473ms）。
        if (!armed) armed = await waitForWarm(gapMs + 400);
        if (!armed) { if (attempt >= total - 1) return false; continue; }
      }
      let response = null, payload = null;
      try {
        response = await fetch("/api/admin/queue/next", { method: "POST", credentials: "same-origin",
          cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ tab, cat: "all", captchaId: armed.id, captchaAnswer: armed.answer }) });
        payload = await response.json().catch(() => null);
      } catch { return false; }
      // 任何一次调用都会消耗验证码（实测返回 next:null 也消耗），立即作废这一张并补弹。
      burnWarm(armed?.id);
      // 不要直接清掉取题闸门：那样 tick 和这里会同时再取一张，实测多扣了一倍令牌（27 vs 12）。
      // 改成「150ms 后允许补下一张」，既快又不重复。
      try { localStorage.setItem(WARM_TRY_KEY, String(Date.now() - WARM_ATTEMPT_MS + 150)); } catch {}
      void warmUp();
      if (response.ok && payload?.next) {
        const got = payload.next;
        globalThis.grabAssistantRecord?.("claim-next-ok", { queue: tab, ticketNo: String(got.ticketNo || got.no || ""),
          reason: "接下一单成功" + (got.outside ? "（来自其他分类）" : ""), text: "id=" + String(got.id) });
        void globalThis.grabAssistantResumePending?.();
        return true;
      }
      if (attempt === total - 1) break;
      if (payload?.code === "CAPTCHA_REQUIRED" || payload?.code === "CAPTCHA_FAILED") {
        await waitForWarm(gapMs + 500);
        continue;
      }
      // next:null —— 说明此刻队列里还没有空闲单；等一小段再打下一发，覆盖"入队比事件晚几百毫秒"。
      const pause = delays
        ? Math.max(60, (delays[Math.min(attempt + 1, delays.length - 1)] || 0) - (delays[attempt] || 0))
        : (attempt === 0 ? gapMs : attempt === 1 ? laterGapMs : lastGapMs);
      // 流水线生效时不再按固定间隔干等：验证码一到就开下一发（最快 ~40–50ms）。
      await new Promise(resolve => setTimeout(resolve, pipelineDepth ? Math.min(30, pause) : pause));
    }
    } finally { pipeline.length = 0; }
    return false;
  };

  // 失败日志 30 秒最多一条；但重试不受日志节流影响，任何失败都立即安排下一次。
  function noteWarmFail(reason, text) {
    const now = Date.now();
    if (now - lastWarmFailNoteAt < 30000) return;
    lastWarmFailNoteAt = now;
    globalThis.grabAssistantRecord?.("captcha-warm-fail", { queue: tab, reason, text });
  }
  function retryWarmSoon() {
    warmFailStreak += 1;
    if (warmFailStreak < 3) { try { localStorage.removeItem(WARM_TRY_KEY); } catch {} }
  }

  let warmFailStreak = 0;
  async function warmUp(force) {
    if (!WARM_CAPTCHA) return;
    if (warming || running || !lifecycle.alive()) return;
    if (globalThis.grabAssistantClaimPaused?.() || !globalThis.grabAssistantMatchesQueue?.()) return;
    const pool = readPool();
    const freshPool = pool.filter(value => Date.now() - value.at < WARM_REFRESH_MS);
    const current = freshPool[0] || null;
    // 常规轮换：手里已经有一张新鲜的就不再取。force（事件触发/答错补弹）只要求池未满。
    if (force ? freshPool.length >= WARM_POOL_MAX : Boolean(current)) return;
    // 被限流期间一次都不取，等网站要求的等待时间过去。
    let blockedUntil = 0;
    try { blockedUntil = Number(localStorage.getItem(WARM_BLOCK_KEY) || 0) || 0; } catch {}
    if (Date.now() < blockedUntil) return;
    // 取题次数本身也要限速：10 分钟内最多 8 次，剩下的额度留给真正的接单验证码。
    if (recentFetches() >= WARM_BUDGET) return;
    // 轮换也要让路：桶里少于 4 枚时不再预解，把额度全留给接单。
    if (tokensAvailable() < 6) return;
    let lastTry = 0;
    try { lastTry = Number(localStorage.getItem(WARM_TRY_KEY) || 0) || 0; } catch {}
    // 手里没有可用弹药（缺失或已过期）时不守 45 秒节奏，立即补一张；
    // 否则每次页面重载都会白等最多 45 秒（实测出现过 65–97 秒空窗）。
    const noAmmo = !current || Date.now() - current.at >= WARM_TTL_MS;
    // 额度自适应的轮换节奏：实测补充速率(1.2/分)与 50 秒轮换的消耗几乎相等，
    // 一旦桶被打空就永远卡在低水位，连发一发放不出来。
    // 所以额度低时先攒（3 分钟一次），攒够再恢复正常节奏（50 秒，保持预解常备）。
    // force（事件到达 / 答错补弹）不受这个节奏限制：单子 2–3 小时才一张，事件一生只该响一次。
    const tokenLevel = tokensAvailable();
    const rotationGap = tokenLevel < 15 ? 180000 : WARM_ATTEMPT_MS;
    if (!force && Date.now() - lastTry < rotationGap &&
        !(noAmmo && tokenLevel >= 15 && Date.now() - lastTry >= WARM_ATTEMPT_MS)) return;
    // 强制补弹时也要守取题闸门的最短间隔：连打 6 张会把 10 分钟额度一次性烧掉。
    if (force && Date.now() - lastTry < 1200) return;
    try { localStorage.setItem(WARM_TRY_KEY, String(Date.now())); } catch {}
    rememberFetch(Date.now());
    warming = true;
    try {
      const challenge = await fetchChallenge();
      const solved = await globalThis.grabAssistantSolveCaptcha?.(challenge, 2500);
      // 只有两轮识别一致才用来抢先提交；不一致就当作没有预解，走原流程。
      // 只要拿到确定答案就采用：两轮一致、单轮解析成功（变体预处理失败时只剩一轮）、
      // 或一轮解析一轮未解析都可以。真正冲突（两轮都解析出但答案不同）在 decide 里已抛出，走不到这里。
      // 之前要求 passes===2，导致变体失败时把可用答案白白丢掉（实测 8 分钟内 3 次）。
      if (!solved || solved.answer == null) {
        noteWarmFail(solved ? "两轮识别不一致，未采用" : "求解返回空",
          solved ? String(solved.recognized || "").slice(0, 30) : "");
        retryWarmSoon();
        return;
      }
      const answer = String(solved.answer).trim();
      if (!answer || answer.length > 10) {
        noteWarmFail("答案异常", answer.slice(0, 30));
        retryWarmSoon();
        return;
      }
      warmFailStreak = 0;
      writeWarm({ id: String(challenge.id), answer, at: Date.now(), text: String(solved.recognized || "").slice(0, 24) });
    } catch { /* 预热失败绝不影响接单 */ }
    finally { warming = false; }
  }
  function scheduleWarm() {
    clearTimeout(warmTimer);
    warmTimer = setTimeout(warmUp, 400);
  }
  // 事件触发的并行备弹：单子 2–3 小时一张，事件到达时池里常常只有一张。
  // 并行取 3 张（每张约 24ms 取题 + 40–70ms 识图），把「开火时手里有题」的概率拉到最高。
  // 额度守卫：只在桶里 >= 24 枚、且 5 分钟预算还剩 3 次以上时才并行备；否则退回单张轮换。
  let arming = 0;
  globalThis.grabAssistantArmCaptcha = function (wanted = 3) {
    if (!WARM_CAPTCHA || running || !lifecycle.alive()) return 0;
    if (globalThis.grabAssistantClaimPaused?.() || !globalThis.grabAssistantMatchesQueue?.()) return 0;
    const have = readPool().filter(value => Date.now() - value.at < WARM_REFRESH_MS).length;
    // 底仓随水位自适应：桶满时留 22 枚（原策略），水位低时只留 8 枚。
    // 原因：按 ID 的 claim 失败不消耗验证码，同一张题能在整串风暴里反复用，
    // 所以「手里至少有一张」远比「桶里剩多少」重要；卡在 22 枚会让 15 枚水位时完全不备弹，
    // 事件一到只能空炮，428 之后再现场识图就必然比对手的 46–55ms 慢。
    const level = tokensAvailable();
    const reserve = level >= 24 ? 22 : 8;
    const room = Math.min(
      Math.max(0, Math.min(WARM_POOL_MAX, Math.max(0, wanted) || 3) - have),
      Math.max(0, level - reserve),
      Math.max(0, WARM_BUDGET - recentFetches()),
      Math.max(0, burstRoom()),
      Math.max(0, 3 - arming));
    if (room <= 0) return 0;
    arming += room;
    for (let i = 0; i < room; i++) {
      // 每一张都走同一条 warmUp(force) 路径，令牌、预算、限流守卫一处生效。
      setTimeout(() => { arming = Math.max(0, arming - 1); void warmUp(true); }, i * 40);
    }
    globalThis.grabAssistantRecord?.("captcha-arm", { queue: tab,
      reason: "事件到达，并行备弹 " + room + " 张（池中已有 " + have + "）" });
    return room;
  };
  // 常备轮换：每 45 秒换一张解好的验证码（TTL 55 秒），保证队列事件到达时手里有现成的答案，
  // 「接下一单」第一次尝试就能带上答案（约 24–40ms），而不是先吃 428 再等重试。
  // 额度守卫：10 分钟最多 20 次（约 8 次/5 分钟，远低于实测约 20 次/5 分钟的限流线），429 时按 Retry-After 停手。
  if (typeof lifecycle.setInterval === "function") lifecycle.setInterval(warmUp, 5000);
  // ID 预热节奏：50ms 一次（极致：独立于 SSE 广播，探测到新单立刻直发）。
  // tickets?limit=1 实测 26 发/秒无限流，20 发/秒留足余量；2 核 2G 扛得住。
  if (typeof lifecycle.setInterval === "function") {
    lifecycle.setInterval(() => { void globalThis.grabAssistantPrewarm(); }, 50);
  }
  globalThis.grabAssistantPrepareClaimCaptcha = function () {
    if (!WARM_CAPTCHA || running || !lifecycle.alive()) return false;
    // 手里已有新鲜答案就不用再取。
    const current = readWarm();
    if (current && Date.now() - current.at < WARM_REFRESH_MS) return false;
    void warmUp();
    return true;
  };
  function retryWait(response, body) {
    const header = response.headers.get("Retry-After");
    if (header && /^\d+(?:\.\d+)?$/.test(header.trim())) return Math.max(1000, Number(header) * 1000);
    if (header && Number.isFinite(Date.parse(header))) return Math.max(1000, Date.parse(header) - Date.now());
    if (Number.isFinite(body?.retryAfterSeconds)) return Math.max(1000, body.retryAfterSeconds * 1000);
    const match = String(body?.error || body?.message || "").match(/(\d+(?:\.\d+)?)\s*(毫秒|秒|分钟)/);
    if (match) return Math.max(1000, Number(match[1]) * (match[2] === "分钟" ? 60000 : match[2] === "秒" ? 1000 : 1));
    return response.status === 503 ? 5000 : 60000;
  }
  async function request(job, path, payload) {
    if (!live(job) || globalThis.grabAssistantClaimPaused?.()) throw Error("接单操作已停止");
    const controller = new AbortController(); job.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 10000);
    const started = Date.now();
    try {
      const response = await fetch(path, { method: payload === undefined ? "GET" : "POST",
        credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { Accept: "application/json", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
      const raw = await response.text();
      let body = null, formatError = false;
      try { body = raw ? JSON.parse(raw) : null; } catch { formatError = true; }
      if (!live(job)) throw Error("接单操作已停止");
      note("claim-api-response", job.target, { text: `${payload === undefined ? "GET captcha" : "POST claim"} HTTP ${response.status}; ${Date.now() - started}ms` });
      if (response.status === 429 || response.status === 503 || /频繁|限流|操作太快|稍后再试/.test(String(body?.error || ""))) {
        const wait = retryWait(response, body);
        globalThis.grabAssistantPauseClaims?.(`${wait}毫秒后重试；${String(body?.error || "网站限流").slice(0, 100)}`);
        throw Error(String(body?.error || "网站限流，自动接单已暂停"));
      }
      if (!response.ok) {
        const error = Error(String(body?.error || body?.message || `接单请求失败（${response.status}）`));
        error.code = body?.code; error.status = response.status; throw error;
      }
      if (formatError) throw Error("接单接口返回格式异常，结果未确认，请查看工单归属");
      return body;
    } finally { clearTimeout(timeout); job.controllers.delete(controller); }
  }
  async function finish(job) {
    if (!live(job)) return;
    const {target} = job;
    close(job);
    // 正常自动任务由原验证模块记录确认；手动模式/超时后的成功仍按服务器结果记录。
    const handled = await globalThis.grabAssistantVerification?.apiResult?.(target.number, true,
      "网站接单接口已明确返回成功");
    if (!handled && lifecycle.alive()) {
      note("confirmed", target, { reason: "网站接单接口已明确返回成功" });
      note("claim-total", target, { reason: "接口发现新单至网站接单成功，包含手动处理时间" });
      await chrome.runtime.sendMessage({ action: "claimConfirmed", ticketNo: target.number, ticketId: String(target.id) }).catch(() => {});
      globalThis.grabAssistantResumePending?.();
    }
  }
  function failure(job, error, keepDialog = false) {
    if (!live(job)) return;
    const message = String(error?.message || "接单结果未确认，请查看工单归属").slice(0, 160);
    note("claim-api-error", job.target, { reason: message, text: error?.code || "" });
    if (keepDialog && job.root) {
      job.message.textContent = message + "；请手动处理。";
      void globalThis.grabAssistantVerification?.apiResult?.(job.target.number, false, message);
    } else {
      close(job);
      void globalThis.grabAssistantVerification?.apiResult?.(job.target.number, false, message);
      showMessage(message);
    }
  }
  function element(tag, text, css) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (css) node.style.cssText = css;
    return node;
  }
  function imageSource(value) {
    if (typeof value !== "string" || value.length > 2_000_000) return false;
    if (/^data:image\/(png|jpeg|webp|svg\+xml)(?:;[^,]*)?,/i.test(value)) return true;
    try { const url = new URL(value, location.href); return url.origin === location.origin && url.pathname.startsWith("/api/admin/") && !url.username && !url.password; } catch { return false; }
  }
  function modal(job, challenge) {
    if (!live(job)) return;
    if (!challenge || !(typeof challenge.id === "string" || Number.isSafeInteger(challenge.id)) ||
        !String(challenge.id) || String(challenge.id).length > 200 || !imageSource(challenge.image)) {
      throw Error("验证码接口格式异常，请从网站手动接单");
    }
    job.challenge = challenge;
    if (job.root) {
      job.image.src = challenge.image; job.input.value = ""; job.submit.disabled = true;
      return;
    }
    const shade = element("div", "", "position:fixed;inset:0;z-index:2147483645;background:#0009;display:grid;place-items:center;padding:20px");
    shade.dataset.grabAssistantApiDialog = tab;
    const dialog = element("div", "", "width:min(480px,100%);background:#15191f;color:#eef1f5;border:1px solid #454c58;border-radius:16px;padding:24px;font:14px/1.5 system-ui");
    dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "接单验证");
    dialog.append(element("h2", "接单验证"), element("p", `工单 ${job.target.number} · 使用网站原接单接口，等待验证通过。`));
    const image = element("img"); image.alt = "算术题"; image.width = 150; image.height = 48; image.src = challenge.image;
    const input = element("input", "", "display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:10px;background:#0b1016;color:#fff;border:1px solid #6b7280;border-radius:6px");
    input.placeholder = "输入计算结果"; input.inputMode = "numeric";
    const message = element("p", "题目在本地识别；无法识别或答错时请手动处理。");
    const buttons = element("div", "", "display:flex;gap:12px;justify-content:flex-end");
    const cancel = element("button", "取消"), change = element("button", "换一张"), submit = element("button", "验证并接单");
    for (const button of [cancel, change, submit]) { button.type = "button"; button.style.cssText = "padding:8px 12px;cursor:pointer;border-radius:6px;background:#235dc5;color:#fff;border:0"; }
    submit.disabled = true;
    buttons.append(cancel, change, submit); dialog.append(image, input, message, buttons); shade.append(dialog);
    Object.assign(job, { root: shade, image, input, submit, message });
    input.addEventListener("input", () => { submit.disabled = !input.value.trim() || job.submitting; });
    cancel.addEventListener("click", () => { close(job); void globalThis.grabAssistantVerification?.apiResult?.(job.target.number, false, "你已取消本次接单验证"); globalThis.grabAssistantResumePending?.(); });
    change.addEventListener("click", () => { if (!job.submitting) void loadChallenge(job).catch(error => failure(job, error, true)); });
    submit.addEventListener("click", () => { void submitAnswer(job); });
    // 先把控件全部准备好，再挂到页面；原验证模块只会看到完整的一张题。
    document.body.append(shade);
    note("claim-api-captcha", job.target, { reason: "网站已返回验证码，沿用本地识别和答案校验" });
  }
  async function loadChallenge(job) {
    if (!live(job) || job.loading) return;
    job.loading = true;
    try { modal(job, await request(job, "/api/admin/captcha")); }
    finally { job.loading = false; }
  }
  async function submitAnswer(job) {
    if (!live(job) || job.submitting || job.loading || !job.input?.value.trim()) return;
    job.submitting = true; job.submit.disabled = true;
    try {
      await request(job, job.path, { ...job.base, captchaId: job.challenge.id, captchaAnswer: job.input.value.trim() });
      await finish(job);
    } catch (error) {
      if (!live(job)) return;
      // 与网站一样答错会换题；原自动任务立即结束，新题保留给人工，不自动重复提交。
      if (error.code === "CAPTCHA_FAILED" || error.code === "CAPTCHA_REQUIRED") {
        failure(job, error, true);
        try { await loadChallenge(job); } catch (next) { failure(job, next, true); }
      } else failure(job, error);
    } finally {
      job.submitting = false;
      if (live(job)) job.submit.disabled = !job.input.value.trim();
    }
  }
  function silentHintMiss(job, error) {
    globalThis.grabAssistantRecord?.("hint-claim-miss", { queue: tab, ticketNo: job.target.number,
      reason: String(error?.message || "").slice(0, 60), text: String(error?.code || "") });
    close(job);
    globalThis.grabAssistantResumePending?.();
  }

  async function start(target) {
    if (running || !eligible(target)) return;
    const job = { target, href: location.href, controllers: new Set(),
      path: `/api/admin/tickets/${target.id}/${tab === "review" ? "review" : "claim"}`,
      base: tab === "review" ? { action: "approve_take" } : {} };
    running = job;
    job.removeStop = lifecycle.onStop(() => close(job));
    note("claim-api-start", target, { reason: "已确认新单，按工单ID发起网站正常接单，不等待列表按钮" });
    if (tab === "review" && !target.reviewShots) note("confirm-dialog", target, { text: "确定", reason: "按已授权的未上传截图通过并接单流程执行" });
    // 验证码预取开关：开启后与接单请求并行取验证码，网站要求验证时省掉一次往返（约 500 毫秒）。
    // 风险：若网站把验证码与本次接单绑定，预取的题会失效（表现为答题错误转人工）。
    // 默认关闭，确认网站允许后才打开。
    // 预解验证码如果在有效期内，直接带上提交：正常情况下这一次就成功，不需要先被拒一次。
    const ready = WARM_CAPTCHA ? readWarm() : null;
    if (ready) {
      burnWarm(ready.id);  // 验证码一次一用，用过立刻作废这一张，失败也不会重复使用同一题
      try {
        await request(job, job.path, { ...job.base, captchaId: ready.id, captchaAnswer: ready.answer });
        await finish(job);
        scheduleWarm();
        return;
      } catch (error) {
        if (!live(job)) return;
        if (target.hint) { silentHintMiss(job, error); return; }
        if (error.code !== "CAPTCHA_FAILED" && error.code !== "CAPTCHA_REQUIRED") { failure(job, error); return; }
        globalThis.grabAssistantRecord?.("captcha-warm-miss", { queue: tab, ticketNo: target.number,
          reason: "预解验证码未被接受，回退原取题流程", text: String(error.code || "") });
      }
    }
    try {
      await request(job, job.path, job.base);
      await finish(job);
    } catch (error) {
      if (!live(job)) return;
      if (error.code === "CAPTCHA_REQUIRED" && !globalThis.grabAssistantClaimPaused?.()) {
        try { await loadChallenge(job); } catch (next) { failure(job, next); }
      } else failure(job, error);
    } finally { scheduleWarm(); }
  }
  globalThis.grabAssistantApiClaimAction = target => !running && eligible(target) ? {
    grabAssistantApiEntry: true,
    textContent: tab === "review" ? "通过并接单" : "接手",
    click() { void start(target); }
  } : null;
})();
