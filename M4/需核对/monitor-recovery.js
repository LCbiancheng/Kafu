"use strict";
// 只在启用、页面加载完成、打开弹窗等事件检查，不增加网站轮询。
globalThis.grabAssistantCreateMonitorRecovery = function ({ version, matches, note = () => {}, timeoutMs = 2000, settleMs = 300 }) {
  const inFlight = new Map(), attempts = new Set(), failures = new Set();
  const key = "monitorRecoveryAttemptsV1";
  const ready = Promise.resolve(chrome.storage.session?.get({ [key]: [] })).then(saved => {
    for (const value of Array.isArray(saved?.[key]) ? saved[key] : []) attempts.add(value);
  }).catch(() => {});
  function probe(tabId) {
    let timer;
    return Promise.race([
      chrome.tabs.sendMessage(tabId, { action: "getMonitorStatus" }).then(report => ({ report }), error => ({ error: String(error?.message || error) })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ timeout: true }), timeoutMs); })
    ]).finally(() => clearTimeout(timer));
  }
  async function inspect(tab) {
    if (!Number.isInteger(tab?.id) || !matches(tab.url || "")) return { state: "inactive" };
    if (tab.status === "loading") return { state: "loading" };
    let reply = await probe(tab.id);
    if (!reply.report && !reply.timeout && (!reply.error || /Receiving end does not exist|Could not establish connection|message port closed|channel closed/i.test(reply.error))) {
      // document_idle可能稍晚于complete，先给正常脚本一次就绪机会。
      await new Promise(resolve => setTimeout(resolve, settleMs));
      reply = await probe(tab.id);
    }
    // 同版本脚本能回复，即使网站网络/登录/限流异常，也不刷新网站来掩盖问题。
    if (reply.report?.contentVersion === version) return { state: "healthy" };
    if (reply.timeout) return { state: "timeout" }; // 超时不等于脚本缺失，避免打断繁忙页面。
    if (reply.report && (reply.report.verificationBusy !== false || reply.report.blockingDialog !== false)) {
      return { state: "busy", reason: "旧版页面仍在工作或无法确认空闲，请完成当前操作后刷新" };
    }
    if (reply.error && !/Receiving end does not exist|Could not establish connection|message port closed|channel closed/i.test(reply.error)) {
      return { state: "unavailable", reason: reply.error.slice(0, 140) };
    }
    // 握手期间可能跳进详情/登录页，刷新前重新确认URL与加载状态。
    const latest = await chrome.tabs.get(tab.id);
    if (!matches(latest.url || "")) return { state: "inactive" };
    if (latest.status === "loading") return { state: "loading" };
    await ready;
    const attemptKey = `${version}:${tab.id}`;
    if (attempts.has(attemptKey)) {
      if (!failures.has(attemptKey)) {
        failures.add(attemptKey);
        note("monitor-recovery-failed", { reason: "自动恢复后网页仍未连接，已停止重复刷新；请查看扩展错误" });
      }
      return { state: "blocked", reason: "自动恢复后网页仍未连接，请查看扩展错误" };
    }
    attempts.add(attemptKey);
    try { await chrome.storage.session?.set({ [key]: [...attempts].slice(-128) }); } catch {}
    note("monitor-recovery", { reason: "队列页脚本缺失或版本失效，自动刷新一次加载当前版本" });
    await chrome.tabs.reload(tab.id);
    return { state: "reloaded" };
  }
  return {
    ensure(tab) {
      if (!Number.isInteger(tab?.id)) return Promise.resolve({ state: "inactive" });
      if (!inFlight.has(tab.id)) {
        const work = inspect(tab).catch(error => ({ state: "unavailable", reason: String(error?.message || error).slice(0, 140) }));
        inFlight.set(tab.id, work.finally(() => inFlight.delete(tab.id)));
      }
      return inFlight.get(tab.id);
    }
  };
};
