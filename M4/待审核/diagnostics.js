"use strict";
globalThis.grabAssistantRecord = function (phase, fields = {}) {
  if (!globalThis.grabAssistantLifecycle?.alive()) return;
  try {
    const result = chrome.runtime.sendMessage({ action: "recordActivity", entry: { phase, ...fields } });
    result?.catch(() => {});
  } catch { /* 记录失败不影响接单 */ }
};
