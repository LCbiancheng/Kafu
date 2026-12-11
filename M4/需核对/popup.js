"use strict";
const toggle = document.getElementById("auto");
const status = document.getElementById("status");
function render() {
  status.textContent = toggle.checked ? "自动验证已开启；是否正在查单请以上方监控状态为准。" : "手动验证模式，队列监控仍运行。完全停止请在Chrome扩展管理中停用。";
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
let recoveryTried = false;
let delayTimer;
let delayDeadline;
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

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function updateDelayWarning(deadline, now) {
  if (deadline === delayDeadline) return;
  clearTimeout(delayTimer);
  delayDeadline = deadline;
  if (deadline > now) {
    delayTimer = setTimeout(() => {
      setText(monitorState, "监控查询已延迟，请检查标签页是否暂停");
    }, deadline - now);
  }
}

function renderMonitor(report) {
  if (!report || !Object.hasOwn(stateMessages, report.status)) return;
  const now = Date.now();
  const oldPage = report.contentVersion !== chrome.runtime.getManifest().version;
  const deadline = !oldPage && report.status === "watching" && Number.isFinite(report.lastAttemptAt)
    ? report.lastAttemptAt + DELAYED_AFTER_MS : undefined;
  updateDelayWarning(deadline, now);
  let state = stateMessages[report.status];
  if (oldPage) state = "页面版本不一致，请刷新队列网页";
  else if (deadline <= now) state = "监控查询已延迟，请检查标签页是否暂停";
  setText(monitorState, state);
  const queue = queueLabels[report.tab] || "";
  const baseline = Number.isInteger(report.baselineCount) ? "启动时已跳过 " + report.baselineCount + " 单" : "";
  const queueCounts = Number.isInteger(report.queueCount) ? "队列返回 " + report.queueCount + " 单 / 待接手 " + report.unassignedCount + " 单" : "";
  const pending = Number.isInteger(report.pendingCount) && report.pendingCount ? "新单等待 " + report.pendingCount + " 单" : "";
  const polling = report.pollingMode === "background" ? "后台调度" : report.pollingMode === "page-fallback" ? "网页计时备用" : "";
  const retry = Number.isFinite(report.nextAttemptAt) && report.nextAttemptAt > now ? "预计 " + timeLabel(report.nextAttemptAt) + " 重试" : "";
  setText(monitorDetail, [queue, polling, baseline, queueCounts, pending, retry, oldPage ? "网页版本 " + (report.contentVersion || "未上报") : ""].filter(Boolean).join(" · "));
  setText(lastCheck, timeLabel(report.lastSuccessAt));
  setText(lastOpened, report.lastOpenedTicket
    ? report.lastOpenedTicket + " · " + timeLabel(report.lastOpenedAt)
    : "—");
  if (oldPage) repairMonitorConnection();
}

function resetMonitor(state, detail = "") {
  updateDelayWarning(undefined, Date.now());
  setText(monitorState, state);
  setText(monitorDetail, detail);
  setText(lastCheck, "—");
  setText(lastOpened, "—");
}

function showDisconnected() {
  resetMonitor("网页脚本未连接", "正在检查是否需要自动恢复监控页。");
  if (recoveryTried) {
    monitorDetail.textContent = "自动恢复尚未就绪；若持续失联，请检查扩展错误。";
    return;
  }
  repairMonitorConnection();
}

function repairMonitorConnection() {
  if (recoveryTried) return;
  recoveryTried = true;
  void chrome.runtime.sendMessage({ action: "ensureMonitorQueue" }).then(result => {
    if (!Number.isInteger(result?.tabId)) {
      resetMonitor(result?.error === "login" ? "需要重新登录客服后台" : "监控页恢复失败"); return;
    }
    activeTabId = result.tabId;
    const recovery = result.recovery?.state;
    if (recovery === "reloaded" || recovery === "loading") {
      resetMonitor("正在自动恢复监控页…", "网页就绪后会自动连接，无需反复重新加载扩展。");
    } else if (recovery === "blocked" || recovery === "busy" || recovery === "unavailable" || recovery === "timeout") {
      resetMonitor("监控页尚未连接", result.recovery.reason || "页面暂未响应，请稍后检查或查看扩展错误。");
    } else connectMonitor();
  }).catch(() => resetMonitor("监控页恢复失败", "请查看扩展错误或刷新队列页。"));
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

chrome.runtime.onMessage?.addListener(message => {
  if (message?.action !== "monitorPageReady" || message.tabId !== activeTabId || message.version !== chrome.runtime.getManifest().version) return;
  const oldPort = monitorPort;
  monitorPort = null;
  oldPort?.disconnect();
  connectMonitor();
});

async function locateMonitor(restore = true) {
  const tabs = await chrome.tabs.query({ url: "https://kefu.ttzzaaww.shop/admin/*" });
  const tab = tabs.filter(item => globalThis.grabAssistantMatchesQueue(item.url || ""))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  activeTabId = tab?.id;
  if (Number.isInteger(activeTabId)) connectMonitor();
  else if (restore) {
    resetMonitor("监控页缺失，正在后台恢复…");
    const result = await chrome.runtime.sendMessage({ action: "ensureMonitorQueue" });
    if (!Number.isInteger(result?.tabId)) {
      resetMonitor(result?.error === "login" ? "需要重新登录客服后台" : "监控页恢复失败", "点击下方按钮打开队列页并检查登录或网络。");
      return;
    }
    activeTabId = result.tabId;
    connectMonitor();
  } else resetMonitor("监控页未打开", "点击下方按钮打开" + globalThis.grabAssistantQueue.label + "的队列页。");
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

let activityChanged = false;
const activityLatest = document.getElementById("activity-latest");
const activityStatus = document.getElementById("activity-status");
const phaseLabels = {
  "monitor-recovery": "正在恢复网页监控", "monitor-recovery-failed": "自动恢复未成功，已停止重复刷新",
  "pending-saved": "保存未处理工单",
  "pending-restored": "恢复未处理工单", "pending-wait": "连续来单，等待当前验证释放",
  "rate-headers": "网站限流响应头",
  "claim-throttled": "网站接单限流，已暂停",
  "confirmed": "网站已确认接手成功", "initialization-error": "验证模块未就绪",
  "baseline": "监控已开始", "target-found": "发现新入队工单", "busy": "等待上一单验证结束", "queue-event": "收到队列通知", "skipped": "跳过工单",
  "row-wait": "等待接手按钮", "reservation-denied": "未获得点击机会", "query-failed": "队列查询失败",
  "opened": "已点击接手", "recognizing": "正在识别", "recognized": "识别完成",
  "retry": "复核识别", "dom-event": "页面发现新单", "grab-total": "发现到提交", "claim-total": "发现到网站确认",
  "submitted": "已提交，等待网站确认", "unconfirmed": "接手结果未确认", "failed": "接单未成功",
  "claim-api-start": "已发起接单请求", "claim-api-response": "网站接口响应",
  "claim-api-error": "网站拒绝接单", "claim-api-captcha": "网站要求验证",
  "canceled": "已取消", "manual": "当前手动验证"
};
function renderActivity(value) {
  const last = Array.isArray(value) ? value.at(-1) : undefined;
  if (!last) {
    setText(activityLatest, "暂无运行记录");
    return;
  }
  let timing = "";
  if (Number.isFinite(last.elapsedMs) && last.elapsedMs >= 0) {
    const label = last.phase === "target-found" ? "查询耗时" :
      last.phase === "grab-total" ? "发现至提交（未确认接单）" :
      last.phase === "claim-total" ? "发现至网站确认" : "流程内记录耗时";
    timing = label + " " + last.elapsedMs + "毫秒";
  }
  setText(activityLatest, [timeLabel(last.at), last.ticketNo ? "工单 " + last.ticketNo : "",
    phaseLabels[last.phase] || last.phase, last.reason || "", last.text && last.text !== last.reason ? last.text : "", timing]
    .filter(Boolean).join(" · "));
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.recentActivity) return;
  activityChanged = true;
  renderActivity(changes.recentActivity.newValue);
});
void chrome.storage.local.get({ recentActivity: [] }).then(value => {
  if (!activityChanged) renderActivity(value.recentActivity);
}).catch(() => {});
document.getElementById("copy-activity").addEventListener("click", async () => {
  try {
    const tabs = await chrome.tabs.query({ url: "https://kefu.ttzzaaww.shop/admin/*" });
    const monitors = await Promise.all(tabs.filter(tab => globalThis.grabAssistantMatchesQueue(tab.url || "")).map(async tab => {
      let timer;
      try {
        const report = await Promise.race([
          chrome.tabs.sendMessage(tab.id, { action: "getMonitorStatus" }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error("连接监控页超时")), 1500); })
        ]);
        return { tabId: tab.id, connected: Boolean(report), report: report || null };
      } catch { return { tabId: tab.id, connected: false, error: "无法连接网页脚本，请刷新队列页" }; }
      finally { clearTimeout(timer); }
    }));
    const saved = await chrome.storage.local.get({ recentActivity: [] });
    const records = Array.isArray(saved.recentActivity) ? saved.recentActivity.slice(-40) : [];
    await navigator.clipboard.writeText(JSON.stringify({ name: globalThis.grabAssistantQueue.label,
      version: chrome.runtime.getManifest().version, exportedAt: new Date().toISOString(),
      monitor: { state: monitorState.textContent, matchingTabCount: monitors.length, tabs: monitors }, records }, null, 2));
    activityStatus.textContent = "实时监控状态和最近历史记录已复制。";
  } catch { activityStatus.textContent = "复制失败，请重试。"; }
});

document.getElementById("build-version").textContent = "版本 " + chrome.runtime.getManifest().version + " · " + globalThis.grabAssistantQueue.label;
