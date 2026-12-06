"use strict";
importScripts("scope.js");

// 同一个工单的点击机会由后台分配，避免多个队列标签页重复打开验证。
const RESERVATION_MS = 120_000;
const reservations = new Map();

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

function reserveTake(ticketNo) {
  if (typeof ticketNo !== "string" || !ticketNo) return false;
  const now = Date.now();
  for (const [number, expiresAt] of reservations) {
    if (expiresAt <= now) reservations.delete(number);
  }
  if (reservations.has(ticketNo)) return false;
  reservations.set(ticketNo, now + RESERVATION_MS);
  return true;
}

function handle(message, tab) {
  if (!message || typeof message !== "object") return;
  if (message.action === "focusTab") {
    focusTab(tab);
  }
}

// 运行记录先攒在内存里再落盘，避免高频事件把存储写满、拖慢后台。
const ACTIVITY_FLUSH_MS = 250;
const ACTIVITY_FLUSH_MAX = 8;
let activityBuffer = [];
let activityTimer = null;
let activityWrites = Promise.resolve();

function flushActivity() {
  activityTimer = null;
  if (!activityBuffer.length) return;
  const batch = activityBuffer;
  activityBuffer = [];
  activityWrites = activityWrites.catch(() => {}).then(async () => {
    const saved = await chrome.storage.local.get({ recentActivity: [] });
    const previous = Array.isArray(saved.recentActivity) ? saved.recentActivity : [];
    await chrome.storage.local.set({ recentActivity: [...previous, ...batch].slice(-40) });
  }).catch(() => {});
}

function recordActivity(value) {
  if (!value || typeof value.phase !== "string") return;
  const entry = { at: Date.now(), phase: value.phase.slice(0, 40), queue: globalThis.grabAssistantQueue.tab };
  for (const key of ["ticketNo", "reason", "text", "answer"]) {
    if (typeof value[key] === "string") entry[key] = value[key].slice(0, 160);
  }
  if (Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0) entry.elapsedMs = Math.round(value.elapsedMs);
  activityBuffer.push(entry);
  if (activityBuffer.length >= ACTIVITY_FLUSH_MAX) {
    clearTimeout(activityTimer);
    flushActivity();
    return;
  }
  if (activityTimer === null) activityTimer = setTimeout(flushActivity, ACTIVITY_FLUSH_MS);
}

// 自动模式常驻内存：OCR 请求不再为每次识别多读一次存储。
let autoVerification = true;
chrome.storage.local.get({ autoVerification: true })
  .then(settings => { autoVerification = settings.autoVerification === true; })
  .catch(() => {});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === "recordActivity") {
    if (!globalThis.grabAssistantMatchesQueue(sender.tab?.url || "")) return;
    recordActivity(message.entry);
    sendResponse({ queued: true });
    return;
  }
  if (message?.action === "openMonitorQueue") {
    ensureMonitorTab(true).then(tab => sendResponse({ tabId: tab.id }), () => sendResponse({ error: "打开监控页失败" }));
    return true;
  }
  if (message?.action === "recognizeArithmetic") return handleOcrMessage(message, sender, sendResponse);
  if (message?.action === "reserveTake") {
    sendResponse(globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") && reserveTake(message.ticketNo));
    return;
  }
  if (globalThis.grabAssistantMatchesQueue(sender.tab?.url || "")) handle(message, sender.tab);
});

// 长连接通道：内容脚本优先走这里，延迟更低
chrome.runtime.onConnect.addListener(port => {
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

// 两轮识别合并成一次往返：两张图一次发给离屏文档，各用一个引擎并行识别。
// 某一轮预处理失败时只发一张，结果仍然可用。
function isImageList(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 2 && value.every(isImagePayload);
}

function handleOcrMessage(message, sender, sendResponse) {
  if (!globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") || !isImageList(message.images)) {
    sendResponse({ error: "图片来源无效，请手动验证。" });
    return;
  }
  if (!autoVerification) {
    sendResponse({ error: "当前为手动模式。" });
    return;
  }
  (async () => {
    const payload = { target: "ocr-document", images: message.images, deadline: message.deadline };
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

// 开启自动模式时提前加载本地引擎，首张图片到来后可直接识别。
async function prepareOcr() {
  if (!autoVerification) return;
  await ensureOcrDocument();
  await chrome.runtime.sendMessage({ target: "ocr-document", operation: "prepare" });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.autoVerification) return;
  autoVerification = changes.autoVerification.newValue === true;
  if (autoVerification) void prepareOcr().catch(() => {});
});
void prepareOcr().catch(() => {});

// 安装和浏览器启动时，为本插件保留一个独立监控页。
let ensuringMonitor;
async function ensureMonitorTab(activate = false) {
  if (!ensuringMonitor) {
    ensuringMonitor = (async () => {
      const tabs = await chrome.tabs.query({ url: "https://kefu.ttzzaaww.shop/admin/*" });
      let tab = tabs.filter(item => globalThis.grabAssistantMatchesQueue(item.url || ""))
        .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
      if (!tab) tab = await chrome.tabs.create({ url: globalThis.grabAssistantQueue.url, active: false });
      return chrome.tabs.update(tab.id, { autoDiscardable: false });
    })().finally(() => { ensuringMonitor = null; });
  }
  const tab = await ensuringMonitor;
  if (activate) focusTab(tab);
  return tab;
}
chrome.runtime.onInstalled.addListener(() => { void ensureMonitorTab().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { void ensureMonitorTab().catch(() => {}); });
