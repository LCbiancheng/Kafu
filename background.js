"use strict";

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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === "reserveTake") {
    sendResponse(Boolean(sender.tab) && reserveTake(message.ticketNo));
    return;
  }
  handle(message, sender.tab);
});

// 长连接通道：内容脚本优先走这里，延迟更低
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "focus") return;
  port.onMessage.addListener(message => handle(message, port.sender?.tab));
});
