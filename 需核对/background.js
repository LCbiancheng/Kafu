"use strict";
importScripts("scope.js");

// 同一个工单的点击机会由后台分配，避免多个队列标签页重复打开验证。
const RESERVATION_MS = 120_000;
const reservations = new Map();
let activityWrites = Promise.resolve();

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

function reserveTake(ticketNo, owner) {
  if (typeof ticketNo !== "string" || !ticketNo) return false;
  const now = Date.now();
  for (const [number, reservation] of reservations) {
    if (reservation.expiresAt <= now) reservations.delete(number);
  }
  if (reservations.has(ticketNo)) return false;
  reservations.set(ticketNo, { owner, expiresAt: now + RESERVATION_MS });
  return true;
}

function handle(message, tab) {
  if (!message || typeof message !== "object") return;
  if (message.action === "focusTab") {
    focusTab(tab);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === "recordActivity") {
    if (!globalThis.grabAssistantMatchesQueue(sender.tab?.url || "")) return;
    const value = message.entry;
    if (!value || typeof value.phase !== "string") return;
    const entry = { at: Date.now(), phase: value.phase.slice(0, 40), queue: globalThis.grabAssistantQueue.tab, version: globalThis.grabAssistantQueue.version };
    for (const key of ["ticketNo", "reason", "text", "answer"]) {
      if (typeof value[key] === "string") entry[key] = value[key].slice(0, 160);
    }
    if (Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0) entry.elapsedMs = Math.round(value.elapsedMs);
    activityWrites = activityWrites.catch(() => {}).then(async () => {
      const saved = await chrome.storage.local.get({ recentActivity: [] });
      const previous = Array.isArray(saved.recentActivity) ? saved.recentActivity : [];
      await chrome.storage.local.set({ recentActivity: [...previous.slice(-39), entry] });
    }).catch(() => {});
    sendResponse({ queued: true });
    return;
  }
  if (message?.action === "openMonitorQueue") {
    ensureMonitorTab(true).then(tab => sendResponse({ tabId: tab.id }), () => sendResponse({ error: "打开监控页失败" }));
    return true;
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
    sendResponse(Number.isInteger(sender.tab?.id) && globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") && reserveTake(message.ticketNo, sender.tab?.id));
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
async function ensureOcrDocument() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOcr) {
    creatingOcr = chrome.offscreen.createDocument({
      url: "ocr.html",
      reasons: ["WORKERS"],
      justification: "在本地识别用户开启自动模式后的接单算术图片"
    }).finally(() => { creatingOcr = null; });
  }
  await creatingOcr;
}

function handleOcrMessage(message, sender, sendResponse) {
  if (!globalThis.grabAssistantMatchesQueue(sender.tab?.url || "") ||
      typeof message.image !== "string" || !message.image.startsWith("data:image/png;base64,") ||
      message.image.length > 2_000_000) {
    sendResponse({ error: "图片来源无效，请手动验证。" });
    return;
  }
  (async () => {
    const settings = await chrome.storage.local.get({ autoVerification: true });
    if (!settings.autoVerification) return { error: "当前为手动模式。" };
    await ensureOcrDocument();
    return chrome.runtime.sendMessage({
      target: "ocr-document", image: message.image, deadline: message.deadline
    });
  })().then(sendResponse, () => sendResponse({ error: "本地 OCR 启动失败，请手动验证。" }));
  return true;
}


// 开启自动模式时提前加载本地引擎，首张图片到来后可直接识别。
async function prepareOcr() {
  const settings = await chrome.storage.local.get({ autoVerification: true });
  if (!settings.autoVerification) return;
  await ensureOcrDocument();
  await chrome.runtime.sendMessage({ target: "ocr-document", operation: "prepare" });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.autoVerification?.newValue === true) {
    void prepareOcr().catch(() => {});
  }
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
