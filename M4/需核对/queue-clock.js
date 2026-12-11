"use strict";
(() => {
  // /api/admin/queue 不在网站限流表内，后台时钟 0.5 秒主动查询。
  // 触发 429 时会按 Retry-After 退避，不会持续冲击。
  const INTERVAL_MS = 500;
  const clients = new Map();
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!clients.size) return;
    const next = Math.min(...[...clients.values()].map(client => client.nextAt));
    timer = setTimeout(tick, Math.max(1, next - Date.now()));
  }
  function drop(port) {
    const client = clients.get(port);
    if (!client) return;
    clients.delete(port);
    try { port.onMessage.removeListener(client.onMessage); } catch {}
    try { port.onDisconnect.removeListener(client.onDisconnect); } catch {}
    schedule();
  }
  // 冷却截止时间（与页面共享，由页面在收到限流时告知）。
  // 冷却期间不再发送 tick，避免在网站要求等待时继续打接口。
  let cooldownUntil = 0;
  function tick() {
    timer = null;
    const now = Date.now();
    if (now < cooldownUntil) {
      // 全部延后到冷却结束，期间零请求。
      for (const client of clients.values()) client.nextAt = cooldownUntil;
      timer = setTimeout(tick, Math.max(1, cooldownUntil - now));
      return;
    }
    for (const [port, client] of [...clients]) {
      if (client.nextAt > now) continue;
      client.nextAt = now + INTERVAL_MS;
      try { port.postMessage({ type: "queue-poll-tick" }); }
      catch { drop(port); }
    }
    schedule();
  }
  // 只给本扩展对应的顶层队列页安排查询。实际HTTP仍走页面原有串行、冷却与限流检查。
  // 后台时钟身份信息：部署后必须能读到与源码一致的间隔。
  // Chrome 会把扩展 Service Worker 的脚本缓存在 profile 里，只改文件不重载扩展会继续跑旧代码。
  globalThis.grabAssistantQueueClockInfo = { intervalMs: INTERVAL_MS };
  globalThis.grabAssistantConnectQueueClock = port => {
    if (port.name !== "queue-poll") return false;
    if (!globalThis.grabAssistantMatchesQueue(port.sender?.tab?.url || "") ||
        (port.sender?.frameId != null && port.sender.frameId !== 0)) {
      try { port.disconnect(); } catch {}
      return true;
    }
    const client = {
      nextAt: Date.now() + INTERVAL_MS,
      onMessage(message) {
        if (!clients.has(port)) return;
        if (message?.type === "queue-query-started") {
          // 实时事件已经唤起过查询时，从该次查询重新计算周期，避免与固定周期叠加。
          client.nextAt = Date.now() + INTERVAL_MS;
          schedule();
          return;
        }
        if (message?.type === "queue-cooldown" && Number.isFinite(message.until)) {
          // 网站要求等待（429/Retry-After）：后台时钟同步暂停，冷却期间零请求。
          cooldownUntil = Math.max(cooldownUntil, message.until);
          for (const entry of clients.values()) entry.nextAt = Math.max(entry.nextAt, cooldownUntil);
          schedule();
        }
      },
      onDisconnect() { drop(port); }
    };
    clients.set(port, client);
    port.onMessage.addListener(client.onMessage);
    port.onDisconnect.addListener(client.onDisconnect);
    try { port.postMessage({ type: "queue-poll-ready" }); }
    catch { drop(port); return true; }
    schedule();
    return true;
  };
})();
