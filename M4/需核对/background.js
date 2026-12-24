"use strict";
importScripts("scope.js");
importScripts("queue-clock.js");
importScripts("monitor-recovery.js");

// 同一个工单的点击机会由后台分配，避免多个队列标签页重复打开验证。
const RESERVATION_MS = 120_000;
const reservations = new Map();
let activityWrites = Promise.resolve();

function queueActivity(value) {
  if (value.phase === "skipped") maybePushBarkMiss(value);
  const entry = { at: Date.now(), phase: value.phase.slice(0, 40), queue: globalThis.grabAssistantQueue.tab, version: globalThis.grabAssistantQueue.version };
  for (const key of ["ticketNo", "reason", "text", "answer"]) {
    if (typeof value[key] === "string") entry[key] = value[key].slice(0, 160);
  }
  if (Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0) entry.elapsedMs = Math.round(value.elapsedMs);
  activityWrites = activityWrites.catch(() => {}).then(async () => {
    const saved = await chrome.storage.local.get({ recentActivity: [] });
    const previous = Array.isArray(saved.recentActivity) ? saved.recentActivity : [];
    // 保留 200 条：40 条时，一个活跃工单的聊天事件就能把整单的接单记录挤掉，事后没法复盘毫秒账。
    await chrome.storage.local.set({ recentActivity: [...previous.slice(-199), entry] });
  }).catch(() => {});
}

// 抢到单后推送到手机（Bark）。推送地址存在 chrome.storage.local.barkUrl，
// 不写进代码库；抢单成功后异步触发，失败静默，绝不阻塞或影响接单流程。
function pushBarkWin(ticketNo) {
  const no = String(ticketNo || "");
  try {
    chrome.storage.local.get(["barkUrl", "barkSeen"]).then(({ barkUrl, barkSeen }) => {
      if (typeof barkUrl !== "string" || !/^https:\/\/api\.day\.app\//.test(barkUrl)) return;
      const now = Date.now();
      const seen = (barkSeen && typeof barkSeen === "object") ? barkSeen : {};
      if (no && seen[no] && now - seen[no] < 60000) return; // 同一单 60 秒内只推一次，避免验证路径重复触发
      if (no) {
        seen[no] = now;
        for (const key of Object.keys(seen)) if (now - seen[key] > 600000) delete seen[key];
        chrome.storage.local.set({ barkSeen: seen }).catch(() => {});
      }
      const title = encodeURIComponent("抢到单了");
      const body = encodeURIComponent(no || "新工单");
      fetch(barkUrl.replace(/\/+$/, "") + "/" + title + "/" + body, { method: "GET", cache: "no-store" }).catch(() => {});
    }).catch(() => {});
  } catch {}
}

// 漏单后异步提醒手机（复用抢到单时配置的 barkUrl）。只在页面已经记录 skipped 之后触发，
// 不参与队列查询、验证码或 /claim，不等待推送结果。
const BARK_ADMIN_NAMES = {
  "16": "客服16", "17": "客服无感", "45": "客服45",
  "54": "客服四季豆", "55": "客服小羊"
};
function pushBarkMiss(ticketNo, adminId) {
  const no = String(ticketNo || "");
  try {
    chrome.storage.local.get(["barkUrl", "barkMissSeen"]).then(({ barkUrl, barkMissSeen }) => {
      if (typeof barkUrl !== "string" || !/^https:\/\/api\.day\.app\//.test(barkUrl)) return;
      const now = Date.now();
      const seen = (barkMissSeen && typeof barkMissSeen === "object") ? barkMissSeen : {};
      if (no && seen[no] && now - seen[no] < 60000) return;
      if (no) {
        seen[no] = now;
        for (const key of Object.keys(seen)) if (now - seen[key] > 86400000) delete seen[key];
        chrome.storage.local.set({ barkMissSeen: seen }).catch(() => {});
      }
      const who = BARK_ADMIN_NAMES[String(adminId)] || "其他客服";
      const title = encodeURIComponent("漏单了");
      const body = encodeURIComponent(no ? ("工单" + no + " 被" + who + "接走了") : ("有工单被" + who + "接走了"));
      fetch(barkUrl.replace(/\/+$/, "") + "/" + title + "/" + body, { method: "GET", cache: "no-store" }).catch(() => {});
    }).catch(() => {});
  } catch {}
}

function maybePushBarkMiss(value) {
  if (!value || value.phase !== "skipped" || !/该工单已有处理人/.test(String(value.reason || ""))) return;
  const match = /(?:^|\s)assigned=(\d+)/.exec(String(value.text || ""));
  if (!match || match[1] === "47") return; // 47 是我们自己
  pushBarkMiss(value.ticketNo, match[1]);
}

function focusTab(tab) {
  if (!tab || typeof tab.id !== "number" || typeof tab.windowId !== "number") return;

  // 激活标签页与查询窗口状态并行，少一次串行等待
  chrome.tabs.update(tab.id, { active: true }, () => void chrome.runtime.lastError);

  chrome.windows.get(tab.windowId, win => {
    if (chrome.runtime.lastError) {
      chrome.windows.update(tab.windowId, { focused: true }, () => void chrome.runtime.lastError);
      return;
    }

    const options = { focused: true };
    if (win?.state === "minimized") options.state = "normal";

    chrome.windows.update(tab.windowId, options, () => void chrome.runtime.lastError);
  });
}

function reserveTake(ticketNo, owner, ticketId) {
  if (typeof ticketNo !== "string" || !ticketNo) return false;
  const now = Date.now();
  for (const [number, reservation] of reservations) {
    if (reservation.expiresAt <= now) reservations.delete(number);
  }
  if (reservations.has(ticketNo)) return false;
  reservations.set(ticketNo, { owner, ticketId: /^[1-9]\d{0,15}$/.test(String(ticketId || "")) ? String(ticketId) : "", expiresAt: now + RESERVATION_MS });
  return true;
}

function handle(message, tab) {
  if (!message || typeof message !== "object") return;
  // 监控心跳不切前台；自动激活仅允许网站确认成功后的claimConfirmed。
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === "recordActivity") {
    if (!globalThis.grabAssistantMatchesQueue(sender.tab?.url || "")) return;
    const value = message.entry;
    if (!value || typeof value.phase !== "string") return;
    queueActivity(value);
    sendResponse({ queued: true });
    return;
  }
  if (message?.action === "claimConfirmed") {
    pushBarkWin(message.ticketNo);
    const held = reservations.get(message.ticketNo);
    let ownSite = false;
    try { const url = new URL(sender.tab?.url || ""); ownSite = url.origin === new URL(globalThis.grabAssistantQueue.url).origin && url.pathname.startsWith("/admin/"); } catch {}
    const allowed = ownSite && held && held.owner === sender.tab?.id && Number.isInteger(sender.tab?.id) && held.expiresAt > Date.now() && !held.confirmed;
    if (!allowed) { sendResponse({ focused: false }); return; }
    held.confirmed = true;
    if (typeof message.ticketId === "string" && held.ticketId && message.ticketId === held.ticketId) {
      // API入口在监控页完成，成功后另开详情，保留队列处理连续来单。
      const url = new URL("/admin/tickets/" + held.ticketId, globalThis.grabAssistantQueue.url).href;
      chrome.tabs.create({ url, active: true, windowId: sender.tab.windowId }).then(tab => {
        focusTab(tab); sendResponse({ focused: true });
      }, () => { focusTab(sender.tab); sendResponse({ focused: true }); });
      return true;
    }
    focusTab(sender.tab);
    sendResponse({ focused: true });
    return;
  }
  if (message?.action === "openMonitorQueue" || message?.action === "ensureMonitorQueue") {
    ensureMonitorTab(message.action === "openMonitorQueue").then(tab => sendResponse({ tabId: tab.id, recovery: tab.recovery }), error => sendResponse({ error: error?.message === "monitor-login" ? "login" : "打开监控页失败" }));
    return true;
  }
  if (message?.action === "monitorReady") {
    if (sender.frameId !== 0 || !globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") || message.version !== globalThis.grabAssistantQueue.version) return;
    void chrome.runtime.sendMessage({ action: "monitorPageReady", tabId: sender.tab.id, version: message.version }).catch(() => {});
    sendResponse({ received: true });
    return;
  }
  if (message?.action === "recognizeArithmetic") return handleOcrMessage(message, sender, sendResponse);
  if (message?.action === "releaseTake") {
    const held = reservations.get(message.ticketNo);
    const released = Boolean(held && Number.isInteger(sender.tab?.id) && held.owner === sender.tab.id);
    if (released) reservations.delete(message.ticketNo);
    sendResponse(released);
    return;
  }
  if (message?.action === "reserveTake") {
    sendResponse(Number.isInteger(sender.tab?.id) && globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") && reserveTake(message.ticketNo, sender.tab?.id, message.ticketId));
    return;
  }
  if (globalThis.grabAssistantMatchesQueue(sender.tab?.url || "")) handle(message, sender.tab);
});

// 长连接通道：内容脚本优先走这里，延迟更低
chrome.runtime.onConnect.addListener(port => {
  if (globalThis.grabAssistantConnectQueueClock(port)) return;
  if (port.name !== "focus") return;
  port.onMessage.addListener(message => {
    if (globalThis.grabAssistantMatchesQueue(port.sender?.tab?.url || "")) handle(message, port.sender.tab);
  });
});

// Offscreen 文档运行本地 OCR，复用同一个识别 worker。
let creatingOcr;
let ocrDocumentReady = false;
async function ensureOcrDocument(force = false) {
  if (ocrDocumentReady && !force) return;
  // 强制重建时也要先确认文档确实不在，否则重复创建会直接报错。
  if (await chrome.offscreen.hasDocument()) {
    ocrDocumentReady = true;
    return;
  }
  ocrDocumentReady = false;
  if (!creatingOcr) {
    creatingOcr = chrome.offscreen.createDocument({
      url: "ocr.html",
      reasons: ["WORKERS"],
      justification: "在本地识别用户开启自动模式后的接单算术图片"
    }).then(() => { ocrDocumentReady = true; }).finally(() => { creatingOcr = null; });
  }
  await creatingOcr;
}

function isImagePayload(value) {
  return typeof value === "string" && value.startsWith("data:image/png;base64,") && value.length <= 2_000_000;
}

// 两轮识别合并成一次往返：两张图一起发给离屏文档，各用一个引擎并行识别。
// 某一轮预处理失败时只发一张，结果仍然可用。
function imageList(message) {
  if (Array.isArray(message.images)) {
    return message.images.length >= 1 && message.images.length <= 2 && message.images.every(isImagePayload)
      ? message.images : null;
  }
  return isImagePayload(message.image) ? [message.image] : null;
}

function handleOcrMessage(message, sender, sendResponse) {
  const images = globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") ? imageList(message) : null;
  if (!images) {
    sendResponse({ error: "图片来源无效，请手动验证。" });
    return;
  }
  // 自动模式常驻内存：识别请求不再为每一单多读一次存储。
  if (!autoVerification) {
    sendResponse({ error: "当前为手动模式。" });
    return;
  }
  (async () => {
    const payload = { target: "ocr-document", deadline: message.deadline };
    if (images.length === 1) payload.image = images[0];
    else payload.images = images;
    await ensureOcrDocument();
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch {
      // 离屏文档被浏览器回收时重建一次再试，避免把整单交给人工。
      await ensureOcrDocument(true);
      return await chrome.runtime.sendMessage(payload);
    }
  })().then(sendResponse, () => sendResponse({ error: "本地 OCR 启动失败，请手动验证。" }));
  return true;
}

// 自动模式常驻内存，省掉每次识别的一次存储读取。
let autoVerification = true;
chrome.storage.local.get({ autoVerification: true })
  .then(settings => { autoVerification = settings.autoVerification === true; })
  .catch(() => {});

// 开启自动模式时提前加载本地引擎，首张图片到来后可直接识别。
async function prepareOcr() {
  if (!autoVerification) return;
  await ensureOcrDocument();
  await chrome.runtime.sendMessage({ target: "ocr-document", operation: "prepare" });
  // 复核用的第二个引擎实例单独预热，不影响首轮引擎的启动速度。
  void chrome.runtime.sendMessage({ target: "ocr-document", operation: "prepare-secondary" }).catch(() => {});
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.autoVerification) return;
  autoVerification = changes.autoVerification.newValue === true;
  if (autoVerification) void prepareOcr().catch(() => {});
});
void prepareOcr().catch(() => {});

// 插件保持开启时保留独立队列页。补页不激活标签或窗口，不改变用户正在处理的页面。
let ensuringMonitor;
const monitoredTabIds = new Set();
const monitorRecovery = globalThis.grabAssistantCreateMonitorRecovery({
  version: globalThis.grabAssistantQueue.version, matches: globalThis.grabAssistantMatchesQueue,
  note: (phase, fields) => queueActivity({ phase, ...fields })
});
function loginPage(url) {
  try { const value = new URL(url); return value.origin === new URL(globalThis.grabAssistantQueue.url).origin && value.pathname.replace(/\/$/, "") === "/admin/login"; }
  catch { return false; }
}
async function ensureMonitorTab(activate = false) {
  if (!ensuringMonitor) {
    ensuringMonitor = (async () => {
      const tabs = await chrome.tabs.query({ url: "https://kefu.ttzzaaww.shop/admin/*" });
      const matching = tabs.filter(item => globalThis.grabAssistantMatchesQueue(item.url || ""));
      for (const item of matching) monitoredTabIds.add(item.id);
      let tab = matching.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
      // 已到登录页时不循环创建队列页；登录完成或用户主动打开时再重试。
      if (!tab && tabs.some(item => loginPage(item.url)) && !activate) throw Error("monitor-login");
      if (!tab) {
        if (!(await chrome.windows.getAll({})).length) throw Error("monitor-no-window");
        tab = await chrome.tabs.create({ url: globalThis.grabAssistantQueue.url, active: false });
      }
      monitoredTabIds.add(tab.id);
      await chrome.tabs.update(tab.id, { autoDiscardable: false });
      const recovery = await monitorRecovery.ensure(tab);
      return { ...tab, recovery };
    })().finally(() => { ensuringMonitor = null; });
  }
  const tab = await ensuringMonitor;
  if (activate) focusTab(tab);
  return tab;
}
function recoverMonitor() { void ensureMonitorTab().catch(() => {}); }
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  const url = change.url || tab?.url || "";
  if (globalThis.grabAssistantMatchesQueue(url)) {
    if (!monitoredTabIds.has(tabId)) {
      monitoredTabIds.add(tabId);
      void chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    }
    if (change.status === "complete") void monitorRecovery.ensure({ ...tab, id: tabId, url });
    return;
  }
  if (!change.url || !monitoredTabIds.delete(tabId) || loginPage(url)) return;
  // 只对真正离开过队列的标签页补页，不监听其他后台页面的每次变化。
  recoverMonitor();
});
chrome.tabs.onRemoved.addListener((tabId, info) => {
  if (!monitoredTabIds.delete(tabId) || info.isWindowClosing) return;
  recoverMonitor();
});
chrome.runtime.onInstalled.addListener(recoverMonitor);
chrome.runtime.onStartup.addListener(recoverMonitor);
// 扩展重新启用/重载与service worker重新启动也会校验，已有对应队列页时复用。
recoverMonitor();
