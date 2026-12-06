"use strict";
const toggle = document.getElementById("auto");
const status = document.getElementById("status");
function render() {
  status.textContent = toggle.checked ? "自动模式已开启，对下一张新单生效。" : "手动模式，输入答案后点击验证按钮。";
}
chrome.storage.local.get({ autoVerification: true }).then(settings => {
  toggle.checked = settings.autoVerification === true;
  toggle.disabled = false;
  render();
}).catch(() => { status.textContent = "读取失败，请重新打开设置。"; });
toggle.addEventListener("change", async () => {
  toggle.disabled = true;
  try {
    await chrome.storage.local.set({ autoVerification: toggle.checked });
    render();
  } catch {
    toggle.checked = !toggle.checked;
    status.textContent = "保存失败，请重试。";
  } finally {
    toggle.disabled = false;
  }
});

const monitorState = document.getElementById("monitor-state");
const monitorDetail = document.getElementById("monitor-detail");
const lastCheck = document.getElementById("last-check");
const lastOpened = document.getElementById("last-opened");
const DELAYED_AFTER_MS = 15000;
let activeTabId;
let monitorPort = null;
let delayTimer;
let timeFormat;
const queueLabels = {
  review: "待审核", verified: "已核验待发货", check: "需核对",
  aftersales: "售后", enquiry: "咨询", waiting_user: "等待用户补充"
};
const stateMessages = {
  starting: "正在建立监控基线",
  watching: "正在监控新单",
  login: "需要重新登录客服后台",
  permission: "队列访问被拒绝，请检查账号权限",
  http: "服务器查询失败，正在重试",
  format: "队列返回异常，请检查登录状态或刷新页面",
  network: "网络查询失败，正在重试",
  throttled: "网站限流，正在按要求暂停查询",
  inactive: "请打开需要监控的客服队列"
};

function timeLabel(timestamp) {
  if (!Number.isFinite(timestamp)) return "—";
  timeFormat ??= new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  });
  return timeFormat.format(timestamp);
}

function updateStateText(text) {
  if (monitorState.textContent !== text) monitorState.textContent = text;
}

function renderMonitor(report) {
  if (!report || !Object.hasOwn(stateMessages, report.status)) return;
  clearTimeout(delayTimer);
  const oldPage = report.contentVersion !== chrome.runtime.getManifest().version;
  updateStateText(oldPage ? "页面版本不一致，请刷新队列网页" : stateMessages[report.status]);
  if (!oldPage && report.status === "watching" && Number.isFinite(report.lastAttemptAt)) {
    const showDelay = () => updateStateText("监控查询已延迟，请检查标签页是否暂停");
    const remaining = report.lastAttemptAt + DELAYED_AFTER_MS - Date.now();
    if (remaining <= 0) showDelay();
    else delayTimer = setTimeout(showDelay, remaining);
  }
  const queue = queueLabels[report.tab] || "";
  const baseline = Number.isInteger(report.baselineCount) ? "启动时已跳过 " + report.baselineCount + " 单" : "";
  const queueCounts = Number.isInteger(report.queueCount) ? "队列返回 " + report.queueCount + " 单 / 待接手 " + report.unassignedCount + " 单" : "";
  const pending = Number.isInteger(report.pendingCount) && report.pendingCount ? "新单等待 " + report.pendingCount + " 单" : "";
  const retry = Number.isFinite(report.nextAttemptAt) && report.nextAttemptAt > Date.now() ? "预计 " + timeLabel(report.nextAttemptAt) + " 重试" : "";
  monitorDetail.textContent = [queue, baseline, queueCounts, pending, retry, oldPage ? "网页版本 " + (report.contentVersion || "未上报") : ""].filter(Boolean).join(" · ");
  lastCheck.textContent = timeLabel(report.lastSuccessAt);
  lastOpened.textContent = report.lastOpenedTicket
    ? report.lastOpenedTicket + " · " + timeLabel(report.lastOpenedAt)
    : "—";
}

function resetMonitor(state, detail = "") {
  clearTimeout(delayTimer);
  updateStateText(state);
  monitorDetail.textContent = detail;
  lastCheck.textContent = "—";
  lastOpened.textContent = "—";
}

function showDisconnected() {
  resetMonitor("打开客服队列页，已打开时请刷新页面", "扩展暂时无法连接当前标签页。");
}

function connectMonitor() {
  if (!Number.isInteger(activeTabId) || monitorPort) return;
  try {
    const port = chrome.tabs.connect(activeTabId, { name: "queue-monitor-status", frameId: 0 });
    monitorPort = port;
    port.onMessage.addListener(report => {
      if (monitorPort === port) renderMonitor(report);
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (monitorPort !== port) return;
      monitorPort = null;
      showDisconnected();
    });
  } catch {
    monitorPort = null;
    showDisconnected();
  }
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId !== activeTabId) return;
  if (change.url && !globalThis.grabAssistantMatchesQueue(change.url)) {
    monitorPort?.disconnect();
    monitorPort = null;
    activeTabId = undefined;
    void locateMonitor().catch(showDisconnected);
    return;
  }
  if (change.status === "loading") {
    const oldPort = monitorPort;
    monitorPort = null;
    oldPort?.disconnect();
    resetMonitor("正在连接当前标签页…");
  } else if (change.status === "complete") {
    connectMonitor();
  }
});

async function locateMonitor() {
  const tabs = await chrome.tabs.query({ url: "https://kefu.ttzzaaww.shop/admin/*" });
  const tab = tabs.filter(item => globalThis.grabAssistantMatchesQueue(item.url || ""))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  activeTabId = tab?.id;
  if (Number.isInteger(activeTabId)) connectMonitor();
  else resetMonitor("监控页未打开", "点击下方按钮打开" + globalThis.grabAssistantQueue.label + "的队列页。");
}
const openQueue = document.getElementById("open-queue");
openQueue.addEventListener("click", async () => {
  openQueue.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ action: "openMonitorQueue" });
    if (!Number.isInteger(result?.tabId)) throw Error("打开失败");
    monitorPort?.disconnect();
    monitorPort = null;
    activeTabId = result.tabId;
    connectMonitor();
  } catch { resetMonitor("打开监控页失败，请重试"); }
  finally { openQueue.disabled = false; }
});
void locateMonitor().catch(showDisconnected);

let recentActivity = [];
const activityLatest = document.getElementById("activity-latest");
const activityStatus = document.getElementById("activity-status");
const phaseLabels = {
  "dom-event": "页面发现新单",
  "confirmed": "网站提示接手成功", "initialization-error": "验证模块未就绪",
  "baseline": "监控已开始", "target-found": "发现新入队工单", "busy": "等待上一单验证结束", "queue-event": "收到队列通知", "skipped": "跳过工单",
  "row-wait": "等待接手按钮", "reservation-denied": "未获得点击机会", "query-failed": "队列查询失败",
  "opened": "已点击接手", "recognizing": "正在识别", "recognized": "识别完成",
  "submitted": "已点击验证并接单", "unconfirmed": "接手结果未确认", "failed": "验证未完成",
  "canceled": "已取消", "manual": "当前手动验证"
};
function renderActivity(value) {
  recentActivity = Array.isArray(value) ? value.slice(-40) : [];
  const last = recentActivity.at(-1);
  if (!last) return;
  activityLatest.textContent = [timeLabel(last.at), last.ticketNo ? "工单 " + last.ticketNo : "", phaseLabels[last.phase] || last.phase, last.reason || "", Number.isFinite(last.elapsedMs) ? last.elapsedMs + "毫秒" : ""].filter(Boolean).join(" · ");
}
void chrome.storage.local.get({ recentActivity: [] }).then(value => renderActivity(value.recentActivity)).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.recentActivity) renderActivity(changes.recentActivity.newValue);
});
document.getElementById("copy-activity").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(JSON.stringify({ name: globalThis.grabAssistantQueue.label, version: chrome.runtime.getManifest().version, records: recentActivity }, null, 2));
    activityStatus.textContent = "运行记录已复制。";
  } catch { activityStatus.textContent = "复制失败，请重试。"; }
});

document.getElementById("build-version").textContent = "版本 " + chrome.runtime.getManifest().version + " · " + globalThis.grabAssistantQueue.label;
