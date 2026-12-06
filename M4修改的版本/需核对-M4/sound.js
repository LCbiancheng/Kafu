"use strict";

// MAIN world：转发队列事件，并根据页面提示音判断是否需要切回标签页。
(() => {
  const PATCHED = "__grabAssistantSoundPatchedCheck";
  const FAST_MODE = true;          // 收到 queue 事件时按原设置切回标签页
  const FAST_DEDUPE_MS = 1000;     // 极速模式自身去重
  const DUPLICATE_MS = 2500;       // 页面随后补响的那一声，在这个窗口内视为重复
  function isOwnQueue() {
    const url = new URL(location.href);
    return url.pathname.replace(/\/$/, "") === "/admin/queue" && url.searchParams.get("tab") === "check";
  }
  let lastMessageAt = 0;
  let lastFastOrderAt = 0;

  // 页面在“用户新消息”时也会响提示音，记录时间，避免把消息提示音也当成新单抢焦点
  window.addEventListener("kefu:live", event => {
    const detail = event?.detail;
    if (!detail || !isOwnQueue()) return;

    // 任何实时事件都说明事件通道是活的，轮询可以放慢。
    try {
      window.postMessage({ grabAssistant: "live-heartbeat" }, location.origin);
    } catch {
      /* ignore */
    }

    if (detail.type === "message") {
      lastMessageAt = Date.now();
      return;
    }

    // queue 事件通常就是新单进队列：无论提示音开关如何，都要通知自动接手逻辑
    if (detail.type === "queue") {
      try {
        window.postMessage(
          { grabAssistant: "queue-event-check", ticketId: detail.ticketId ?? null },
          location.origin
        );
      } catch {
        /* ignore */
      }
      // 切回标签页沿用页面的提示音开关。
      if (FAST_MODE) fastOrder();
    }
  });

  function fastOrder() {
    if (!isOwnQueue()) return;
    const now = Date.now();
    if (now - lastFastOrderAt < FAST_DEDUPE_MS) return;
    lastFastOrderAt = now;

    // 页面提示音开关关闭时不打扰
    try {
      if (localStorage.getItem("kefu-admin-queue-sound") !== "1") return;
    } catch {
      return;
    }

    try {
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      window.postMessage({ grabAssistant: "focus-tab-check" }, location.origin);
    } catch {
      /* ignore */
    }
  }

  function scheduleFocus() {
    setTimeout(() => {
      try {
        if (!isOwnQueue()) return;
        // 页面已经在前台就不打扰
        if (document.visibilityState === "visible" && document.hasFocus()) return;
        // 刚响过用户消息提示音，不抢焦点
        if (Date.now() - lastMessageAt < 1200) return;
        window.postMessage({ grabAssistant: "focus-tab-check" }, location.origin);
      } catch {
        /* ignore */
      }
    }, 0);
  }

  // 识别页面的提示音以保留切前台行为，按原样播放页面音效。
  function patch(ContextCtor) {
    if (!ContextCtor || !ContextCtor.prototype || ContextCtor.prototype[PATCHED]) return;
    const realCreateOscillator = ContextCtor.prototype.createOscillator;
    if (typeof realCreateOscillator !== "function") return;

    ContextCtor.prototype.createOscillator = function (...args) {
      const oscillator = realCreateOscillator.apply(this, args);
      let gainNode = null;

      const realConnect = oscillator.connect;
      oscillator.connect = function (destination, ...rest) {
        if (destination && destination.gain &&
            typeof destination.gain.cancelScheduledValues === "function") {
          gainNode = destination;
        }
        return realConnect.call(oscillator, destination, ...rest);
      };

      const realStart = oscillator.start;
      oscillator.start = function (...startArgs) {
        try {
          const frequency = Number(oscillator.frequency?.value);
          if (isOwnQueue() && oscillator.type === "sine" && Math.abs(frequency - 880) < 1 && gainNode) {
            if (Date.now() - lastFastOrderAt >= DUPLICATE_MS) {
              scheduleFocus();
            }
          }
        } catch {
          /* 判断失败就保持原样 */
        }
        return realStart.apply(oscillator, startArgs);
      };

      return oscillator;
    };

    ContextCtor.prototype[PATCHED] = true;
  }

  patch(window.AudioContext);
  if (window.webkitAudioContext && window.webkitAudioContext !== window.AudioContext) {
    patch(window.webkitAudioContext);
  }
})();
