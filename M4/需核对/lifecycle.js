"use strict";
(() => {
  if (globalThis.grabAssistantLifecycle) return;
  const native = {
    setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval?.bind(globalThis), clearInterval: globalThis.clearInterval?.bind(globalThis),
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
    requestAnimationFrame: globalThis.requestAnimationFrame?.bind(globalThis),
    cancelAnimationFrame: globalThis.cancelAnimationFrame?.bind(globalThis)
  };
  const cleanups = new Set(), timeouts = new Set(), intervals = new Set(), frames = new Set();
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const id of timeouts) native.clearTimeout(id);
    for (const id of intervals) native.clearInterval(id);
    for (const id of frames) native.cancelAnimationFrame?.(id);
    timeouts.clear(); intervals.clear(); frames.clear();
    for (const dispose of [...cleanups].reverse()) { try { dispose(); } catch {} }
    cleanups.clear();
    // MAIN世界没有扩展API，通过队列专属DOM事件撤下桥接和原生confirm包装。
    try { window.dispatchEvent(new CustomEvent("grab-assistant-stop-" + globalThis.grabAssistantQueue.tab)); } catch {}
  }
  function alive() {
    if (stopped) return false;
    try { if (typeof chrome.runtime.id === "string" && chrome.runtime.id) return true; } catch {}
    stop();
    return false;
  }
  function onStop(dispose) {
    if (stopped) { try { dispose(); } catch {} return () => {}; }
    cleanups.add(dispose);
    return () => cleanups.delete(dispose);
  }
  function timeout(fn, ms, ...args) {
    if (!alive()) return null;
    const id = native.setTimeout(() => { timeouts.delete(id); if (alive()) fn(...args); }, ms);
    timeouts.add(id); return id;
  }
  function clearTimeout(id) { timeouts.delete(id); native.clearTimeout(id); }
  function interval(fn, ms, ...args) {
    if (!alive()) return null;
    const id = native.setInterval(() => { if (alive()) fn(...args); }, ms);
    intervals.add(id); return id;
  }
  function clearInterval(id) { intervals.delete(id); native.clearInterval(id); }
  function listen(target, type, fn, options) {
    if (!target || !alive()) return () => {};
    const wrapped = (...args) => { if (alive()) return fn(...args); };
    target.addEventListener(type, wrapped, options);
    const dispose = () => target.removeEventListener(type, wrapped, options);
    const remove = onStop(dispose);
    return () => { remove(); dispose(); };
  }
  function subscribe(event, fn) {
    if (!alive()) return () => {};
    const wrapped = (...args) => { if (alive()) return fn(...args); };
    event.addListener(wrapped);
    const dispose = () => event.removeListener(wrapped);
    const remove = onStop(dispose);
    return () => { remove(); dispose(); };
  }
  function observe(fn) {
    const observer = new MutationObserver((...args) => { if (alive()) fn(...args); });
    onStop(() => observer.disconnect());
    return observer;
  }
  async function race(promise) {
    let remove = () => {};
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        remove = onStop(() => reject(Error("扩展已停用，任务结束")));
      })]);
    } finally { remove(); }
  }
  const lifecycle = { alive, stop, onStop, listen, subscribe, observe, race,
    setTimeout: timeout, clearTimeout, setInterval: interval, clearInterval,
    queueMicrotask(fn) { native.queueMicrotask(() => { if (alive()) fn(); }); }
  };
  if (typeof native.requestAnimationFrame === "function") lifecycle.requestAnimationFrame = fn => {
    if (!alive()) return null;
    const id = native.requestAnimationFrame(value => { frames.delete(id); if (alive()) fn(value); });
    frames.add(id); return id;
  };
  globalThis.grabAssistantLifecycle = lifecycle;
})();
