"use strict";
(() => {
  const lifecycle = globalThis.grabAssistantLifecycle;
  if (!lifecycle?.alive()) return;
  let port = null;
  function ensurePort() {
    if (port || !lifecycle.alive()) return port;
    try {
      const current = chrome.runtime.connect({ name: "focus" });
      port = current;
      const removeDisconnect = lifecycle.subscribe(current.onDisconnect, () => {
        removeStop(); removeDisconnect();
        if (port === current) port = null;
      });
      const removeStop = lifecycle.onStop(() => { try { current.disconnect(); } catch {} });
    } catch { port = null; lifecycle.alive(); }
    return port;
  }
  function send(message) {
    if (!lifecycle.alive() || !globalThis.grabAssistantMatchesQueue()) return;
    const current = ensurePort();
    if (current) {
      try { current.postMessage(message); return; } catch { port = null; }
    }
    try { chrome.runtime.sendMessage(message, () => { void chrome.runtime.lastError; lifecycle.alive(); }); }
    catch { lifecycle.alive(); }
  }
  if (globalThis.grabAssistantMatchesQueue()) ensurePort();
  lifecycle.setInterval(() => send({ action: "ping" }), 25000);
})();
