"use strict";
(() => {
  let automatic = false;
  let active = null;
  let scheduled = false;
  let initialized = false;
  let settingsFailed = false;
  let inspectTimer;
  let progressTimer;
  let progressRevision = 0;
  function trace(job, phase, fields = {}) {
    globalThis.grabAssistantRecord?.(phase, { ticketNo: job?.ticketNo || "", elapsedMs: job ? Date.now() - job.createdAt : 0, ...fields });
  }

  const settingsReady = chrome.storage.local.get({ autoVerification: true }).then(settings => {
    if (!initialized) automatic = settings.autoVerification === true;
  }).catch(error => { if (!initialized) settingsFailed = true; console.warn("[待审核助手] 无法读取验证模式", error); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.autoVerification) return;
    initialized = true;
    settingsFailed = false;
    automatic = changes.autoVerification.newValue === true;
    if (!automatic) {
      if (active) release(active, "已切换为手动验证");
    }
  });

  function visible(node) {
    return node?.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility !== "hidden";
  }

  function progress(text, tone = "busy", title = "抢单助手") {
    let indicator = document.getElementById("grab-assistant-review-recognition-status");
    if (!indicator) {
      indicator = document.createElement("div");
      indicator.id = "grab-assistant-review-recognition-status";
      indicator.setAttribute("role", "status");
      indicator.setAttribute("aria-live", "polite");
      indicator.setAttribute("aria-atomic", "true");
      indicator.style.cssText = "position:fixed;right:16px;top:16px;z-index:2147483647;" +
        "max-width:min(360px,calc(100vw - 32px));padding:14px 18px;border-radius:10px;" +
        "color:#fff;font:600 14px/1.6 system-ui,sans-serif;box-shadow:0 4px 20px #0003;" +
        "pointer-events:none;overflow-wrap:anywhere;display:grid;gap:4px";
      document.body.append(indicator);
    }
    indicator.style.backgroundColor = tone === "success" ? "#166534" : tone === "notice" ? "#92400e" : "#bd570e";
    const heading = document.createElement("strong");
    heading.style.fontSize = "17px";
    heading.textContent = title;
    const detail = document.createElement("span");
    detail.textContent = text;
    indicator.replaceChildren(heading, detail);
    indicator.style.display = "grid";
    clearTimeout(progressTimer);
    const revision = ++progressRevision;
    progressTimer = setTimeout(() => {
      if (revision === progressRevision) indicator.style.display = "none";
    }, 3000);
  }

  function status(dialog, text, tone = "busy", title = "待审核助手已接管") {
    progress((active?.ticketNo ? "工单 " + active.ticketNo + " · " : "") + text, tone, title);
    if (!dialog) return;
    let label = dialog.querySelector('[data-grab-verification-status]');
    if (!label) {
      label = document.createElement("p");
      label.dataset.grabVerificationStatus = "";
      label.setAttribute("role", "status");
      label.style.cssText = "font-size:14px;font-weight:600;line-height:1.6;margin-top:10px";
      dialog.append(label);
    }
    label.textContent = title + " · " + text;
  }

  function release(job, message, title = "已交给人工", outcome = "") {
    if (active !== job) return;
    active = null;
    clearTimeout(inspectTimer);
    if (job.input) job.input.readOnly = job.inputWasReadOnly;
    trace(job, outcome || (title === "提交结果未确认" ? "unconfirmed" : title === "自动验证已停止" ? "canceled" : "failed"), { reason: message });
    status(job.dialog, (job.ticketNo ? "工单 " + job.ticketNo + " · " : "") + message, outcome === "confirmed" ? "success" : "notice", title);
  }

  function stillActive(job, dialog, image, source) {
    if (active !== job) return false;
    const valid = automatic && Date.now() < job.expires && location.href === job.href &&
      visible(dialog) && image.src === source && job.input.isConnected &&
      dialog.contains(job.input);
    if (!valid) release(job, "题目或页面已变化，请手动确认。");
    return valid;
  }

  async function verify(job, dialog, image, input) {
    job.started = true;
    job.dialog = dialog;
    job.input = input;
    job.inputWasReadOnly = input.readOnly;
    input.readOnly = true;
    const source = image.src;
    let timeout;
    trace(job, "recognizing");
    status(dialog, "首轮自动处理，答案框暂时锁定；可点击取消停止。");
    try {
      // 包括图片解码和后台引擎启动，超时后释放输入框。
      const result = await Promise.race([
        (async () => {
          if (!image.complete) await image.decode();
          if (!stillActive(job, dialog, image, source)) return null;
          if (!image.naturalWidth || !image.naturalHeight ||
              image.naturalWidth > 1000 || image.naturalHeight > 500) {
            throw Error("题目图片格式异常");
          }
          const prepared = globalThis.grabAssistantPrepareImage(image);
          job.operator = prepared.operator;
          job.operandDigits = prepared.operandDigits || null;
          status(dialog, "正在识别算术题（单次）…");
          return chrome.runtime.sendMessage({
            action: "recognizeArithmetic", image: prepared.image, deadline: job.expires
          });
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error("识别超时")), Math.max(0, job.expires - Date.now()));
        })
      ]);
      if (!stillActive(job, dialog, image, source)) return;
      if (result?.error) throw Error(result.error);
      const recognized = String(result?.text || "").replace(/\s+/g, "").slice(0, 32);
      const answer = globalThis.grabAssistantArithmetic(recognized, job.operator, job.operandDigits);
      if (answer === null) {
        if (job.operandDigits && globalThis.grabAssistantArithmetic(recognized, job.operator) !== null) {
          throw Error("识别数字位数与图片不一致「" + recognized + "」，未自动提交");
        }
        throw Error(recognized ? "未能解析识别结果「" + recognized + "」" : "OCR 未读到算式");
      }

      trace(job, "recognized", { text: recognized, answer });
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, answer);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      status(dialog, "识别为「" + recognized + "」，结果 " + answer + "，正在提交…");
      await new Promise(resolve => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(fallback);
          resolve();
        };
        const fallback = setTimeout(finish, 100);
        if (document.visibilityState === "visible" && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => requestAnimationFrame(finish));
        }
      });
      if (!stillActive(job, dialog, image, source)) return;
      if (input.value !== answer) throw Error("页面未接受识别结果");
      const buttons = Array.from(dialog.querySelectorAll("button")).filter(button =>
        button.textContent.trim() === "验证并接单" && visible(button)
      );
      if (buttons.length !== 1 || buttons[0].matches(':disabled, [aria-disabled="true"]')) {
        throw Error("验证按钮暂时不可用");
      }
      clearTimeout(timeout);
      job.feedbackBeforeSubmit = new Map(feedbackNodes().map(node => [node, { text: node.textContent.trim(), visible: visible(node) }]));
      job.submitted = true;
      job.source = source;
      job.expires = Date.now() + 8000;
      status(dialog, "已点击验证并接单一次，正在等待网站返回结果。", "busy", "等待后台确认");
      trace(job, "submitted");
      buttons[0].click();
      inspect();
    } catch (error) {
      if (active === job) {
        release(job, (error?.message || "识别失败").slice(0, 100) + "，请手动处理。");
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  function feedbackNodes() {
    return Array.from(document.querySelectorAll('[role="alert"], [data-sonner-toast], [data-radix-toast-viewport] li, .text-red-500, .text-red-600'));
  }
  function feedback(job) {
    const local = Array.from(job.dialog.querySelectorAll('[role="alert"], .text-red-500, .text-red-600'));
    const nodes = [...new Set([...feedbackNodes(), ...local])].filter(node => {
      if (!visible(node)) return false;
      const previous = job.feedbackBeforeSubmit?.get(node);
      return !previous || previous.text !== node.textContent.trim() || !previous.visible;
    });
    const rejected = nodes.find(node =>
      (local.includes(node) || /接手|接单|验证|验证码|工单|频繁|限流|操作太快|稍后再试/.test(node.textContent)) &&
      /错误|失败|过期|不正确|已被|频繁|限流|拒绝|操作太快|稍后再试/.test(node.textContent));
    const succeeded = nodes.find(node => {
      const text = node.textContent.trim();
      return /^(接手成功|接单成功|领取成功|已成功接手)[！!。\s]*$/.test(text) ||
        (job.ticketNo && text.includes(job.ticketNo) && /接手成功|接单成功|已分配给(你|您|我)/.test(text));
    });
    return { rejected: rejected?.textContent.trim().slice(0, 120) || "", succeeded: succeeded?.textContent.trim().slice(0, 120) || "" };
  }

  function inspect() {
    scheduled = false;
    clearTimeout(inspectTimer);
    const job = active;
    if (!job || !automatic) return;
    if (job.submitted) {
      // 页面可能在关闭弹窗的同一轮更新中，将错误显示在全局提示里。
      const { rejected, succeeded } = feedback(job);
      if (rejected) {
        release(job, "页面提示：" + rejected);
        return;
      }
      if (succeeded) {
        release(job, "网站提示：" + succeeded, "网站提示接手成功", "confirmed");
        return;
      }
      if (!visible(job.dialog) || job.href !== location.href) {
        release(job, "验证框已关闭，尚未确认接手成功，请查看后台工单归属。", "提交结果未确认");
        return;
      }
      const image = job.dialog.querySelector('img[alt="算术题"]');
      if (image && image.src !== job.source) {
        release(job, "题目已更新，请手动处理。");
        return;
      }
      if (Date.now() >= job.expires) {
        release(job, "后台结果尚未确认，请查看工单后再操作。", "提交结果未确认");
        return;
      }
      inspectTimer = setTimeout(inspect, 100);
      return;
    }
    if (job.started) return;
    if (job.href !== location.href) {
      progress("页面已切换，验证任务结束", "notice");
      release(job, "页面已切换，验证任务结束。", "验证流程已结束");
      return;
    }
    if (Date.now() >= job.expires) {
      release(job, "请检查接单窗口。", "等待验证框超时");
      return;
    }
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(dialog =>
      visible(dialog) && dialog.textContent.includes("接单验证")
    );
    if (dialogs.length === 1) {
      const dialog = dialogs[0];
      const image = dialog.querySelector('img[alt="算术题"]');
      const inputs = dialog.querySelectorAll('input[placeholder="输入计算结果"]');
      if (image && inputs.length === 1) {
        job.expires = Date.now() + 4000;
        console.log("[待审核助手] 已检测到接单验证框，开始本地 OCR");
        void verify(job, dialog, image, inputs[0]);
        return;
      }
    }
    // CSS 动画结束未必产生 DOM 变更，仅在当前新单任务等待弹窗时补查。
    inspectTimer = setTimeout(inspect, 100);
  }

  const observer = new MutationObserver(() => {
    if (!active || scheduled) return;
    scheduled = true;
    queueMicrotask(inspect);
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });

  document.addEventListener("beforeinput", event => {
    if (active?.input === event.target && event.isTrusted) {
      event.preventDefault();
    }
  }, true);
  document.addEventListener("click", event => {
    if (!event.isTrusted || !active) return;
    const button = event.target.closest?.("button");
    if (!button || !button.closest?.('[role="dialog"]')) return;
    const dialog = button.closest('[role="dialog"]');
    if (active.dialog && dialog !== active.dialog) return;
    const label = button.textContent.trim();
    if (label === "取消") {
      release(active, "你已取消本次验证。", "自动验证已停止");
    } else if (["换一张", "验证并接单"].includes(label)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  globalThis.grabAssistantVerification = {
    notify(message, tone = "busy", title = globalThis.grabAssistantQueue.label) {
      if (active) return false;
      progress(message, tone, title);
      return true;
    },
    arm(ticketNo = "") {
      if (!globalThis.grabAssistantMatchesQueue()) return false;
      if (active?.submitted && (!visible(active.dialog) || active.href !== location.href)) inspect();
      if (active) return false;
      clearTimeout(inspectTimer);
      const job = { href: location.href, ticketNo: String(ticketNo).slice(0, 80), createdAt: Date.now(), expires: Date.now() + 10000, started: false };
      active = job;
      void settingsReady.then(() => {
        if (active !== job) return;
        if (settingsFailed) {
          release(job, "读取自动模式设置失败，请重新加载插件并刷新网页。", "插件尚未就绪");
          return;
        }
        if (!automatic) {
          active = null;
          trace(job, "manual");
          console.log("[待审核助手] 当前为手动验证模式");
          progress("当前为手动验证模式", "notice", "等待人工验证");
          return;
        }
        progress("已发现新单，等待验证框…", "busy", "待审核助手已接管");
        inspect();
      });
      return true;
    }
  };
})();
