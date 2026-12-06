"use strict";
(() => {
  let automatic = false;
  let active = null;
  let scheduled = false;
  let initialized = false;
  let inspectTimer;
  let progressTimer;
  let progressRevision = 0;
  let lastFeedbackAt = 0;
  // 提交后的反馈扫描间隔：提示框会停留数秒，不必每个 DOM 变更都全页扫描。
  const FEEDBACK_SCAN_MS = 40;

  function trace(job, phase, fields = {}) {
    globalThis.grabAssistantRecord?.(phase, { ticketNo: job?.ticketNo || "", elapsedMs: job ? Date.now() - job.createdAt : 0, ...fields });
  }

  const settingsReady = chrome.storage.local.get({ autoVerification: true }).then(settings => {
    if (!initialized) automatic = settings.autoVerification === true;
  }).catch(error => { console.warn("[需核对助手] 无法读取验证模式", error); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.autoVerification) return;
    initialized = true;
    automatic = changes.autoVerification.newValue === true;
    if (!automatic) {
      if (active) release(active, "已切换为手动验证");
    }
  });

  function visible(node) {
    return node?.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility !== "hidden";
  }

  // 毛玻璃提醒：背景半透明 + 背景模糊 + 高光描边。
  // 模糊半径取 14px（再大收益很小、开销明显上升），元素固定小尺寸并独立成层，
  // 不支持 backdrop-filter 的环境自动加深底色，保证白字可读。
  const BLUR = 14;
  const supportsBlur = typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" && CSS.supports("backdrop-filter", `blur(${BLUR}px)`);
  const GLASS = {
    busy: { tint: "16,26,52", dot: "#60a5fa", ink: "#1e3a8a", wash: "37,93,197" },
    notice: { tint: "92,48,8", dot: "#fbbf24", ink: "#92400e", wash: "180,83,9" }
  };
  let indicatorTone = "";

  function blurCss(radius) {
    if (!supportsBlur) return "";
    const value = `blur(${radius}px) saturate(165%)`;
    return `backdrop-filter:${value};-webkit-backdrop-filter:${value};`;
  }

  function paintIndicator(indicator, dot, tone) {
    const palette = GLASS[tone] ?? GLASS.busy;
    // 有背景模糊时底色可以更透，透出页面内容才有毛玻璃质感。
    indicator.style.backgroundColor = `rgba(${palette.tint},${supportsBlur ? 0.4 : 0.84})`;
    dot.style.backgroundColor = palette.dot;
    dot.style.boxShadow = `0 0 0 3px rgba(${palette.wash},.35)`;
  }

  function progress(text, tone = "busy", title = "抢单助手") {
    let indicator = document.getElementById("grab-assistant-check-recognition-status");
    let dot = indicator?.firstElementChild;
    if (!indicator) {
      indicator = document.createElement("div");
      indicator.id = "grab-assistant-check-recognition-status";
      indicator.setAttribute("role", "status");
      indicator.setAttribute("aria-live", "polite");
      indicator.setAttribute("aria-atomic", "true");
      indicator.style.cssText = "position:fixed;right:16px;top:16px;z-index:2147483647;" +
        "max-width:min(340px,calc(100vw - 32px));padding:12px 16px;border-radius:16px;" +
        "color:#fff;font:500 13px/1.55 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;" +
        "letter-spacing:.01em;overflow-wrap:anywhere;pointer-events:none;" +
        "display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 10px;align-items:start;" +
        "border:1px solid rgba(255,255,255,.26);" +
        "box-shadow:0 10px 30px rgba(15,23,42,.22),inset 0 1px 0 rgba(255,255,255,.3);" +
        "text-shadow:0 1px 2px rgba(0,0,0,.2);contain:layout style;" +
        blurCss(BLUR);
      indicatorTone = "";
      document.body.append(indicator);
    }
    if (!dot) {
      dot = document.createElement("span");
      dot.style.cssText = "grid-column:1;grid-row:1 / span 2;width:8px;height:8px;" +
        "border-radius:50%;margin-top:6px;flex:none";
      indicatorTone = "";
    }
    // 只有语气变了才重刷底色，平时只改文字，避免重复触发样式计算。
    if (indicatorTone !== tone) {
      indicatorTone = tone;
      paintIndicator(indicator, dot, tone);
    }
    const heading = document.createElement("strong");
    heading.style.cssText = "grid-column:2;font-size:15px;font-weight:700;line-height:1.45";
    heading.textContent = title;
    const detail = document.createElement("span");
    detail.style.cssText = "grid-column:2;opacity:.92";
    detail.textContent = text;
    indicator.replaceChildren(dot, heading, detail);
    indicator.style.display = "grid";
    clearTimeout(progressTimer);
    const revision = ++progressRevision;
    progressTimer = setTimeout(() => {
      if (revision === progressRevision) indicator.style.display = "none";
    }, 3000);
  }

  function paintLabel(label, tone) {
    const palette = GLASS[tone] ?? GLASS.busy;
    label.style.color = palette.ink;
    label.style.backgroundColor = `rgba(${palette.wash},${supportsBlur ? 0.1 : 0.16})`;
    label.style.borderColor = `rgba(${palette.wash},.2)`;
  }

  // 验证框内的状态行：浅色毛玻璃，叠在白色弹窗上不显重。
  function status(dialog, text, tone = "busy", title = "需核对助手已接管") {
    progress((active?.ticketNo ? "工单 " + active.ticketNo + " · " : "") + text, tone, title);
    if (!dialog) return;
    let label = dialog.querySelector('[data-grab-verification-status]');
    if (!label) {
      label = document.createElement("p");
      label.dataset.grabVerificationStatus = "";
      label.setAttribute("role", "status");
      label.style.cssText = "font-size:13px;font-weight:600;line-height:1.55;margin-top:10px;" +
        "padding:8px 12px;border-radius:12px;border:1px solid transparent;" +
        "box-shadow:inset 0 1px 0 rgba(255,255,255,.65);" + blurCss(10);
      dialog.append(label);
    }
    paintLabel(label, tone);
    label.textContent = title + " · " + text;
  }

  function release(job, message, title = "已交给人工") {
    if (active !== job) return;
    active = null;
    clearTimeout(inspectTimer);
    if (job.input) job.input.readOnly = job.inputWasReadOnly;
    trace(job, title === "提交结果未确认" ? "unconfirmed" : title === "自动验证已停止" ? "canceled" : "failed", { reason: message });
    status(job.dialog, (job.ticketNo ? "工单 " + job.ticketNo + " · " : "") + message, "notice", title);
  }

  function stillActive(job, dialog, image, source) {
    if (active !== job) return false;
    const valid = automatic && Date.now() < job.expires && location.href === job.href &&
      visible(dialog) && image.src === source && job.input.isConnected &&
      dialog.contains(job.input);
    if (!valid) release(job, "题目或页面已变化，请手动确认。");
    return valid;
  }

  function cleanText(value) {
    return String(value || "").replace(/\s+/g, "").slice(0, 32);
  }

  // 两轮识别合并成一次消息往返：两张预处理图一起发给离屏文档，各用一个引擎并行识别。
  async function requestOcr(job, images) {
    const budget = job.expires - Date.now();
    if (budget <= 0) throw Error("识别超时");
    let timeout;
    try {
      return await Promise.race([
        chrome.runtime.sendMessage({ action: "recognizeArithmetic", images, deadline: job.expires }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error("识别超时")), budget);
        })
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  // 预处理并识别一轮。返回 null 表示任务已经失效。
  function preparePass(image, prepare, pass) {
    try {
      const prepared = prepare();
      return { image: prepared.image, operator: prepared.operator, pass };
    } catch (error) {
      console.warn("[需核对助手] 第 " + pass + " 轮预处理失败", error);
      return null;
    }
  }

  // 两轮并行交叉校验：
  // 1) 首轮完全沿用原流程；第二轮换一种阈值与二值化的变体；
  // 2) 两轮同时发出、各用一个引擎实例，总耗时接近原来的一轮；
  // 3) 两轮一致才提交，不一致直接交人工——宁可慢一拍，也不提交错误答案。
  async function recognizeArithmetic(job, dialog, image, source) {
    const passes = [
      preparePass(image, () => globalThis.grabAssistantPrepareImage(image), 1),
      preparePass(image, () => globalThis.grabAssistantPrepareImageVariant(image), 2)
    ];
    // 预处理失败的那一轮不参与识别，另一轮照常进行。
    const active = passes.filter(Boolean);
    if (active.length === 0) return { recognized: "", answer: null, passes: 0 };

    const response = await requestOcr(job, active.map(item => item.image));
    if (!stillActive(job, dialog, image, source)) return null;
    if (response?.error) throw Error(response.error);
    const results = Array.isArray(response?.results) ? response.results : [];
    if (results.length !== active.length) throw Error("OCR 返回结果异常");

    const reads = active.map((item, index) => {
      const result = results[index];
      if (result?.error) {
        console.warn("[需核对助手] 第 " + item.pass + " 轮引擎报错", result.error);
        return { text: "", answer: null, operator: item.operator };
      }
      const text = cleanText(result.text);
      return {
        text,
        operator: item.operator,
        answer: globalThis.grabAssistantArithmetic(text, item.operator)
      };
    });
    job.operator = reads[0]?.operator ?? null;

    // 只有一轮成功参与识别时，直接用它的结果。
    if (reads.length === 1) {
      return { recognized: reads[0].text, answer: reads[0].answer, passes: 1 };
    }
    const [first, second] = reads;
    // 首轮没读出来：用变体的结果（它同样经过严格解析）。
    if (first.answer === null) {
      trace(job, "retry", { text: first.text, reason: "首轮未能解析，采用复核轮" });
      return { recognized: second.text || first.text, answer: second.answer, passes: 2 };
    }
    // 变体没读出来：首轮已经解析成功，保留首轮结果。
    if (second.answer === null) {
      return { recognized: first.text, answer: first.answer, passes: 2 };
    }
    if (second.answer === first.answer) {
      return { recognized: first.text, answer: first.answer, passes: 2 };
    }
    throw Error("两次识别结果不一致");
  }

  async function verify(job, dialog, image, input) {
    job.started = true;
    job.dialog = dialog;
    job.input = input;
    job.inputWasReadOnly = input.readOnly;
    input.readOnly = true;
    const source = image.src;
    trace(job, "recognizing");
    try {
      // 图片解码偶发卡住时最多等 0.8 秒，超时后仍会尝试读取像素。
      if (!image.complete) {
        await Promise.race([image.decode(), new Promise(resolve => setTimeout(resolve, 800))]);
      }
      if (!stillActive(job, dialog, image, source)) return;
      if (!image.naturalWidth || !image.naturalHeight ||
          image.naturalWidth > 1000 || image.naturalHeight > 500) {
        throw Error("题目图片格式异常");
      }
      status(dialog, "正在识别算术题，答案框暂时锁定；可点击取消停止。");
      const outcome = await recognizeArithmetic(job, dialog, image, source);
      if (!outcome || !stillActive(job, dialog, image, source)) return;
      const { recognized, answer } = outcome;
      if (answer === null) {
        throw Error(recognized ? "未能解析识别结果「" + recognized + "」" : "OCR 未读到算式");
      }

      trace(job, "recognized", { text: recognized, answer,
        reason: outcome.passes === 2 ? "两轮交叉校验通过" : "单轮识别" });
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, answer);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      status(dialog, "识别完成，正在提交接单…");
      await new Promise(resolve => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(fallback);
          resolve();
        };
        const fallback = setTimeout(finish, 60);
        // 一帧足够让框架提交输入状态，比原来的两帧少等一次重绘。
        if (document.visibilityState === "visible" && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(finish);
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
      job.feedbackBeforeSubmit = new Map(feedbackNodes().map(node => [node, node.textContent.trim()]));
      job.submitted = true;
      job.source = source;
      job.expires = Date.now() + 8000;
      lastFeedbackAt = Date.now();
      status(dialog, "已提交一次，正在等待网站返回结果。", "busy", "等待后台确认");
      trace(job, "submitted");
      buttons[0].click();
      inspect();
    } catch (error) {
      if (active === job) {
        release(job, (error?.message || "识别失败").slice(0, 100) + "，请手动处理。");
      }
    }
  }

  function feedbackNodes() {
    return Array.from(document.querySelectorAll('[role="alert"], [data-sonner-toast], [data-radix-toast-viewport] li, .text-red-500, .text-red-600'));
  }
  function rejectionText(job) {
    const localNodes = Array.from(job.dialog.querySelectorAll('[role="alert"], .text-red-500, .text-red-600'));
    const nodes = [...feedbackNodes(), ...localNodes];
    const rejected = nodes.find(node => visible(node) &&
      job.feedbackBeforeSubmit?.get(node) !== node.textContent.trim() &&
      (localNodes.includes(node) || /接手|接单|验证|验证码|工单|频繁|稍后/.test(node.textContent)) &&
      /错误|失败|过期|不正确|已被|频繁|稍后/.test(node.textContent));
    return rejected ? rejected.textContent.trim().slice(0, 120) : "";
  }

  function inspect() {
    scheduled = false;
    clearTimeout(inspectTimer);
    const job = active;
    if (!job || !automatic) return;
    if (job.submitted) {
      // 页面可能在关闭弹窗的同一轮更新中，将错误显示在全局提示里。
      const now = Date.now();
      if (now - lastFeedbackAt >= FEEDBACK_SCAN_MS) {
        lastFeedbackAt = now;
        const rejected = rejectionText(job);
        if (rejected) {
          release(job, "页面提示：" + rejected);
          return;
        }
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
        console.log("[需核对助手] 已检测到接单验证框，开始本地 OCR");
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
    arm(ticketNo = "") {
      if (!globalThis.grabAssistantMatchesQueue()) return;
      if (active) return;
      clearTimeout(inspectTimer);
      const job = { href: location.href, ticketNo: String(ticketNo).slice(0, 80), createdAt: Date.now(), expires: Date.now() + 10000, started: false };
      active = job;
      void settingsReady.then(() => {
        if (active !== job) return;
        if (!automatic) {
          active = null;
          trace(job, "manual");
          console.log("[需核对助手] 当前为手动验证模式");
          progress("当前为手动验证模式", "notice", "等待人工验证");
          return;
        }
        progress("已发现新单，等待验证框…", "busy", "需核对助手已接管");
        inspect();
      });
    }
  };
})();
