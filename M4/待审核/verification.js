"use strict";
(() => {
  const lifecycle = globalThis.grabAssistantLifecycle;
  if (!lifecycle?.alive()) return;
  const { setTimeout, clearTimeout, setInterval, queueMicrotask, requestAnimationFrame } = lifecycle;
  let automatic = false;
  let active = null;
  let scheduled = false;
  let initialized = false;
  let settingsFailed = false;
  let inspectTimer;
  let progressTimer;
  let progressRevision = 0;
  const pendingConfirmations = new Set();
  const ambiguousSuccess = new WeakMap();
  let confirmationTimer;
  let confirmationScheduled = false;

  function trace(job, phase, fields = {}) {
    globalThis.grabAssistantRecord?.(phase, { ticketNo: job?.ticketNo || "", elapsedMs: job ? Date.now() - job.createdAt : 0, ...fields });
  }

  const settingsReady = chrome.storage.local.get({ autoVerification: true }).then(settings => {
    if (!initialized) automatic = settings.autoVerification === true;
  }).catch(error => { if (!initialized) settingsFailed = true; console.warn(LOG + "无法读取验证模式", error); });
  lifecycle.subscribe(chrome.storage.onChanged, (changes, area) => {
    if (area !== "local" || !changes.autoVerification) return;
    initialized = true;
    settingsFailed = false;
    automatic = changes.autoVerification.newValue === true;
    if (!automatic) {
      if (active) release(active, "已切换为手动验证");
    }
  });

  // 队列专属的标识运行时派生：两个助手共用同一个页面，提示框 ID 必须区分开。
  const QUEUE_TAB = globalThis.grabAssistantQueue?.tab || "queue";
  const QUEUE_LABEL = globalThis.grabAssistantQueue?.label || "抢单助手";
  const INDICATOR_ID = "grab-assistant-" + QUEUE_TAB + "-recognition-status";
  const LOG = "[" + QUEUE_LABEL + "] ";

  function visible(node) {
    return node?.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility !== "hidden";
  }

  // 最朴实的提醒：纯色底、无背景模糊、无阴影、无动画、无圆点。
  // 毛玻璃的 backdrop-filter 每次显示都要额外合成一次，提示框又正好在抢单关键路径上弹出，
  // 所以全部去掉，只保留「能看懂」这一件事。
  const TONES = { busy: "#235dc5", notice: "#92400e", success: "#166534" };

  function progress(text, tone = "busy", title = "抢单助手") {
    let indicator = document.getElementById(INDICATOR_ID);
    if (!indicator) {
      indicator = document.createElement("div");
      indicator.id = INDICATOR_ID;
      indicator.setAttribute("role", "status");
      indicator.setAttribute("aria-live", "polite");
      indicator.style.cssText = "position:fixed;right:16px;top:16px;z-index:2147483647;" +
        "max-width:min(340px,calc(100vw - 32px));padding:8px 12px;" +
        "color:#fff;font:600 13px/1.45 system-ui,sans-serif;overflow-wrap:anywhere;" +
        "pointer-events:none;display:none";
      document.body.append(indicator);
    }
    indicator.style.backgroundColor = TONES[tone] ?? TONES.busy;
    const heading = document.createElement("strong");
    heading.textContent = title;
    const detail = document.createElement("span");
    detail.textContent = " " + text;
    indicator.replaceChildren(heading, detail);
    indicator.style.display = "block";
    clearTimeout(progressTimer);
    const revision = ++progressRevision;
    progressTimer = setTimeout(() => {
      if (revision === progressRevision) indicator.style.display = "none";
    }, 3000);
  }

  // 验证框内的状态行同样改成纯色，不做任何模糊和阴影。
  function status(dialog, text, tone = "busy", title = QUEUE_LABEL + "已接管") {
    progress((active?.ticketNo ? "工单 " + active.ticketNo + " · " : "") + text, tone, title);
    if (!dialog) return;
    let label = dialog.querySelector('[data-grab-verification-status]');
    if (!label) {
      label = document.createElement("p");
      label.dataset.grabVerificationStatus = "";
      label.setAttribute("role", "status");
      label.style.cssText = "font-size:13px;font-weight:600;line-height:1.5;margin-top:10px";
      dialog.append(label);
    }
    label.style.color = TONES[tone] ?? TONES.busy;
    label.textContent = title + " · " + text;
  }

  function release(job, message, title = "已交给人工", outcome = "") {
    let confirmation;
    const wasActive = active === job;
    if (!wasActive && !pendingConfirmations.has(job)) return;
    if (wasActive) { active = null; clearTimeout(inspectTimer); }
    pendingConfirmations.delete(job);
    if (!pendingConfirmations.size) clearTimeout(confirmationTimer);
    if (outcome === "confirmed") {
      globalThis.grabAssistantClaimConfirmed?.();
      trace(job, "claim-total", { elapsedMs: Date.now() - job.detectedAt, reason: "插件发现新单至网站明确确认接手成功" });
      confirmation = chrome.runtime.sendMessage({ action: "claimConfirmed", ticketNo: job.ticketNo, ...(job.apiTicketId ? { ticketId: job.apiTicketId } : {}) }).catch(() => {});
    }
    if (job.input) job.input.readOnly = job.inputWasReadOnly;
    trace(job, outcome || (title === "提交结果未确认" ? "unconfirmed" : title === "自动验证已停止" ? "canceled" : "failed"), { reason: message });
    if (!active || active === job) status(job.dialog, (job.ticketNo ? "工单 " + job.ticketNo + " · " : "") + message, outcome === "confirmed" ? "success" : "notice", title);
    if (wasActive) queueMicrotask(() => globalThis.grabAssistantResumePending?.());
    return confirmation;
  }

  function stillActive(job, dialog, image, source) {
    if (!lifecycle.alive() || active !== job) return false;
    if (globalThis.grabAssistantClaimPaused?.()) {
      release(job, "网站要求暂停操作，请等待限流结束后再接手。");
      return false;
    }
    const valid = automatic && Date.now() < job.expires && location.href === job.href &&
      visible(dialog) && image.src === source && job.input.isConnected &&
      dialog.contains(job.input);
    if (!valid) release(job, "题目或页面已变化，请手动确认。");
    return valid;
  }

  // 用户没上传图片时，页面会先弹一个确认（「用户尚未上传图片，是否确认接单」），
  // 点确认之后才进入算术题验证；上传过图片的工单不会弹，直接进入验证。
  // 提示可能弹在顶部，不一定是标准对话框，所以容器类型放宽到任意元素：
  // 只认「未上传 + 接单」的文案，只点唯一的确认按钮，绝不碰取消。
  const CONFIRM_HINT = /未上传|没有上传|尚未上传/;
  const CONFIRM_TOPIC = /接单/;
  const CONFIRM_LABELS = new Set(["确认", "确定", "确认接单"]);
  const CONFIRM_MAX_CLICKS = 2;
  const CONFIRM_RETRY_MS = 300;
  // 确认提示的文案很短；容器文本过长说明爬到了页面外层，不予处理。
  const CONFIRM_MAX_TEXT = 200;
  const CONFIRM_MAX_ANCESTORS = 6;
  const CONFIRM_CONTAINERS = '[role="dialog"], dialog[open], [role="alert"], [data-sonner-toast], ' +
    '[data-radix-toast-viewport] li, [data-state="open"]';

  function confirmButtonIn(container) {
    const buttons = Array.from(container.querySelectorAll("button"))
      .filter(button => CONFIRM_LABELS.has(button.textContent.trim()));
    // 必须是唯一的一个确认按钮，避免在多按钮弹窗里点错。
    if (buttons.length !== 1) return null;
    const button = buttons[0];
    if (button.matches(':disabled, [aria-disabled="true"]') || !visible(button)) return null;
    return button;
  }

  function matchConfirm(container) {
    if (!container || !visible(container)) return null;
    const text = container.textContent || "";
    if (text.length > CONFIRM_MAX_TEXT) return null;
    if (!CONFIRM_HINT.test(text) || !CONFIRM_TOPIC.test(text)) return null;
    const button = confirmButtonIn(container);
    return button ? { container, button, label: button.textContent.trim() } : null;
  }

  function pendingConfirmTarget() {
    // 先看常见的弹层容器
    for (const container of document.querySelectorAll(CONFIRM_CONTAINERS)) {
      const hit = matchConfirm(container);
      if (hit) return hit;
    }
    // 再从确认按钮向上找最近的提示容器（顶部提示条等自定义结构）
    const buttons = Array.from(document.querySelectorAll("button")).filter(button =>
      CONFIRM_LABELS.has(button.textContent.trim()) && visible(button) &&
      !button.matches(':disabled, [aria-disabled="true"]'));
    for (const button of buttons) {
      let node = button.parentElement;
      for (let level = 0; node && level < CONFIRM_MAX_ANCESTORS; level++, node = node.parentElement) {
        const hit = matchConfirm(node);
        if (hit) return hit;
      }
    }
    return null;
  }

  function cleanText(value) {
    return String(value || "").replace(/\s+/g, "").slice(0, 32);
  }

  // 解析一轮识别结果；位数证据与识别文本冲突时单独标记出来。
  function evaluate(result, prepared) {
    if (result?.error) return { text: "", answer: null, mismatch: false, operator: prepared.operator, failed: true };
    const text = cleanText(result?.text);
    let answer = globalThis.grabAssistantArithmetic(text, prepared.operator, prepared.operandDigits || null);
    // 尾部噪声（实测出现过 "8-6=-=?"）会让解析失败：截到第一个等号再试一次。
    // 只在原解析已失败时兜底，不会改变本来能解析成功的结果。
    if (answer === null && text.includes("=")) {
      answer = globalThis.grabAssistantArithmetic(text.split("=")[0], prepared.operator, prepared.operandDigits || null);
    }
    const mismatch = answer === null && Boolean(prepared.operandDigits) &&
      globalThis.grabAssistantArithmetic(text, prepared.operator) !== null;
    return { text, answer, mismatch, operator: prepared.operator, confidence: result?.confidence };
  }

  function preparePass(prepare, pass) {
    try {
      const prepared = prepare();
      if (!prepared || typeof prepared.image !== "string") throw Error("预处理结果无效");
      return prepared;
    } catch (error) {
      console.warn(LOG + "第 " + pass + " 轮预处理失败", error);
      return null;
    }
  }

  // 两轮识别合并成一次消息往返：两张预处理图一起发给离屏文档，各用一个引擎并行识别。
  async function requestOcr(job, images) {
    const budget = Math.max(0, job.expires - Date.now());
    let timeout;
    try {
      return await lifecycle.race(Promise.race([
        chrome.runtime.sendMessage({
          action: "recognizeArithmetic",
          ...(images.length === 1 ? { image: images[0] } : { images }),
          deadline: job.expires
        }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error("识别超时")), budget);
        })
      ]));
    } finally {
      clearTimeout(timeout);
    }
  }

  // 两轮并行交叉校验：
  // 1) 首轮完全沿用原流程；第二轮换一种阈值与二值化的变体；
  // 2) 两轮同时发出、各用一个引擎实例，总耗时接近原来的一轮；
  // 3) 两轮一致才提交，不一致直接交人工——宁可慢一拍，也不提交错误答案。
  // 两轮结果的取舍规则集中在这里：弹窗路径和预热路径必须完全一致，宁可交人工也不猜。
  // 两轮答案不一致时补第三轮（换一个阈值方向），按多数决，避免把整单交回人工。
  function prepareThird(image) {
    if (typeof globalThis.grabAssistantPrepareStandard !== "function") return null;
    return preparePass(() => globalThis.grabAssistantPrepareStandard(image,
      { scale: 2, binarize: true, thresholdShift: 30 }), 3);
  }

  function decide(reads, job) {
    if (reads.length >= 3) {
      const usable = reads.filter(read => !read.mismatch);
      const tally = new Map();
      for (const read of usable) {
        if (read.answer === null) continue;
        tally.set(read.answer, (tally.get(read.answer) || 0) + 1);
      }
      for (const [answer, votes] of tally) {
        if (votes >= 2) {
          const read = usable.find(item => item.answer === answer);
          return { recognized: read.text, answer, passes: reads.length, agreed: true };
        }
      }
      if (job) trace(job, "retry", { text: usable.map(read => read.text).join(" / "), reason: "三轮结果不一致，交人工" });
      throw Error("三次识别结果不一致");
    }
    if (reads.length === 1) {
      const only = reads[0];
      if (only.mismatch) throw Error("识别数字位数与图片不一致「" + only.text + "」，未自动提交");
      return { recognized: only.text, answer: only.answer, passes: 1 };
    }
    const [first, second] = reads;
    if (first.mismatch || second.mismatch) {
      const bad = first.mismatch ? first : second;
      throw Error("识别数字位数与图片不一致「" + bad.text + "」，未自动提交");
    }
    const chosen = first.answer === null ? second : second.answer === null ? first : null;
    if (chosen) {
      if (chosen.mismatch) throw Error("识别数字位数与图片不一致「" + chosen.text + "」，未自动提交");
      if (first.answer === null && job) trace(job, "retry", { text: first.text, reason: "首轮未能解析，采用复核轮" });
      return { recognized: chosen.text, answer: chosen.answer, passes: 2, agreed: false };
    }
    if (first.answer === second.answer) {
      return { recognized: first.text, answer: first.answer, passes: 2, agreed: true };
    }
    if (job) trace(job, "retry", { text: first.text + " / " + second.text, reason: "两轮结果不一致，交人工" });
    throw Error("两次识别结果不一致");
  }

  function buildPasses(image) {
    const passes = [preparePass(() => globalThis.grabAssistantPrepareImage(image), 1)];
    // 复核变体不可用时退回单轮，行为与原版一致。
    const variant = typeof globalThis.grabAssistantPrepareImageVariant === "function"
      ? preparePass(() => globalThis.grabAssistantPrepareImageVariant(image), 2) : null;
    if (variant) passes.push(variant);
    return passes.filter(Boolean);
  }

  async function recognizeArithmetic(job, dialog, image, source) {
    const active = buildPasses(image);
    if (active.length === 0) return { recognized: "", answer: null, passes: 0 };

    const response = await requestOcr(job, active.map(item => item.image));
    if (!stillActive(job, dialog, image, source)) return null;
    if (response?.error) throw Error(response.error);

    const results = active.length === 1 ? [response] : response?.results;
    if (!Array.isArray(results) || results.length !== active.length) throw Error("OCR 返回结果异常");
    const reads = active.map((item, index) => evaluate(results[index], item));
    job.operator = reads[0]?.operator ?? null;
    job.operandDigits = active[0].operandDigits || null;
    // 两轮答案不同时，按同一张图再识别一轮（阈值方向相反），三轮多数决。
    if (reads.length === 2 && reads[0].answer !== null && reads[1].answer !== null &&
        reads[0].answer !== reads[1].answer) {
      const third = prepareThird(image);
      if (third && stillActive(job, dialog, image, source)) {
        const extra = await requestOcr(job, [third.image]);
        if (!stillActive(job, dialog, image, source)) return null;
        if (extra && !extra.error) reads.push(evaluate(extra, third));
      }
    }
    return decide(reads, job);
  }

  // 供接单入口在空闲时预解验证码：不弹窗、不碰页面，只做预处理+双轮识别+同一套取舍规则。
  // 网站 /api/admin/captcha 返回 expiresIn=60，题目与具体工单无关，所以可以提前解好。
  globalThis.grabAssistantSolveCaptcha = async function (challenge, timeoutMs) {
    if (!challenge || typeof challenge.image !== "string" || !challenge.image) throw Error("验证码格式异常");
    // 预处理要的是已经解码的 <img>，不是地址字符串。走和弹窗一样的路径：挂进页面等 onload。
    // 不用 img.decode()：实测在这个页面里会一直不 settle，用 onload 是 1-2 毫秒。
    const element = document.createElement("img");
    element.alt = "算术题";
    element.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:150px;height:48px;pointer-events:none";
    const host = document.body || document.documentElement;
    let decodeTimer;
    let active = [];
    try {
      host?.append?.(element);
      element.src = challenge.image;
      if (!(element.complete && element.naturalWidth)) {
        await Promise.race([
          new Promise((resolve, reject) => {
            element.onload = resolve;
            element.onerror = () => reject(Error("验证码图片加载失败"));
          }),
          new Promise((_, reject) => {
            decodeTimer = setTimeout(() => reject(Error("验证码图片加载超时")),
              Math.max(300, Math.min(3000, Number(timeoutMs) || 2000)));
          })
        ]);
      }
      if (!element.naturalWidth || !element.naturalHeight ||
          element.naturalWidth > 1000 || element.naturalHeight > 500) throw Error("验证码图片格式异常");
      active = buildPasses(element);
    } finally {
      clearTimeout(decodeTimer);
      element.onload = element.onerror = null;
      element.remove();
    }
    if (active.length === 0) throw Error("验证码预处理失败");
    const deadline = Date.now() + Math.max(300, Math.min(5000, Number(timeoutMs) || 2000));
    let timeout;
    let response;
    try {
      response = await lifecycle.race(Promise.race([
        chrome.runtime.sendMessage({
          action: "recognizeArithmetic",
          ...(active.length === 1 ? { image: active[0].image } : { images: active.map(item => item.image) }),
          deadline
        }),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(Error("识别超时")), deadline - Date.now()); })
      ]));
    } finally { clearTimeout(timeout); }
    if (response?.error) throw Error(response.error);
    const results = active.length === 1 ? [response] : response?.results;
    if (!Array.isArray(results) || results.length !== active.length) throw Error("OCR 返回结果异常");
    const reads = active.map((item, index) => evaluate(results[index], item));
    if (active.length === 2 && reads[0].answer !== null && reads[1].answer !== null &&
        reads[0].answer !== reads[1].answer) {
      const third = prepareThird(element);
      if (third) {
        const extra = await lifecycle.race(Promise.race([
          chrome.runtime.sendMessage({ action: "recognizeArithmetic", image: third.image, deadline }),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(Error("识别超时")), Math.max(300, deadline - Date.now())); })
        ]));
        if (extra && !extra.error) reads.push(evaluate(extra, third));
      }
    }
    return decide(reads, null);
  };

  async function verify(job, dialog, image, input) {
    job.started = true;
    job.dialog = dialog;
    job.input = input;
    job.inputWasReadOnly = input.readOnly;
    input.readOnly = true;
    const source = image.src;
    let timeout;
    trace(job, "recognizing");
    try {
      // 包括图片解码和后台引擎启动，超时后释放输入框。
      const outcome = await lifecycle.race(Promise.race([
        (async () => {
          if (!image.complete) await image.decode();
          if (!stillActive(job, dialog, image, source)) return null;
          if (!image.naturalWidth || !image.naturalHeight ||
              image.naturalWidth > 1000 || image.naturalHeight > 500) {
            throw Error("题目图片格式异常");
          }
          return recognizeArithmetic(job, dialog, image, source);
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error("识别超时")), Math.max(0, job.expires - Date.now()));
        })
      ]));
      if (!outcome || !stillActive(job, dialog, image, source)) return;
      const { recognized, answer } = outcome;
      if (answer === null) {
        throw Error(recognized ? "未能解析识别结果「" + recognized + "」" : "OCR 未读到算式");
      }

      trace(job, "recognized", { text: recognized, answer,
        reason: outcome.agreed ? "两轮答案一致" : outcome.passes === 2 ? "单轮有效，另一轮未能解析" : "单轮识别" });
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, answer);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise(resolve => {
        let finished = false;
        let channel;
        let removeStop = () => {};
        const finish = () => {
          if (finished) return;
          finished = true;
          removeStop();
          clearTimeout(fallback);
          channel?.port1.close();
          channel?.port2.close();
          resolve();
        };
        const fallback = setTimeout(finish, 100);
        removeStop = lifecycle.onStop(finish);
        if (!lifecycle.alive()) return;
        if (document.visibilityState === "visible" && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => requestAnimationFrame(finish));
        } else if (typeof MessageChannel === "function") {
          // 后台页动画帧会暂停，定时器也可能合并；两次消息任务让框架先提交输入状态。
          channel = new MessageChannel();
          let turns = 0;
          channel.port1.onmessage = () => { if (++turns >= 2) finish(); else channel.port2.postMessage(0); };
          channel.port2.postMessage(0);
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
      buttons[0].click();
      trace(job, "submitted");
      trace(job, "grab-total", { elapsedMs: Date.now() - job.detectedAt, text: recognized, answer,
        reason: "插件发现新单至发出提交；不含发现前等待与网站确认" });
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
  // 提交后的结果提示：每个 DOM 变更都要检查，所以先做便宜的文本判断，
  // 只有文本命中才去算可见性（getComputedStyle 才是这里最贵的一步）。
  function feedback(job) {
    const local = Array.from(job.dialog?.querySelectorAll('[role="alert"], .text-red-500, .text-red-600') || []);
    const nodes = [...new Set([...feedbackNodes(), ...local])];
    const otherSubmitted = [...pendingConfirmations, ...(active ? [active] : [])].some(other => other !== job && other.submitted);
    const changed = node => {
      const previous = job.feedbackBeforeSubmit?.get(node);
      return !previous || previous.text !== node.textContent.trim() || !previous.visible;
    };
    const rejected = nodes.find(node =>
      (local.includes(node) || /接手|接单|验证|验证码|工单|频繁|限流|操作太快|稍后再试/.test(node.textContent)) &&
      /错误|失败|过期|不正确|已被|频繁|限流|拒绝|操作太快|稍后再试/.test(node.textContent) &&
      (!otherSubmitted || local.includes(node) || (job.ticketNo && node.textContent.includes(job.ticketNo))) &&
      changed(node) && visible(node));
    const succeeded = nodes.find(node => {
      const text = node.textContent.trim();
      const generic = /^(接手成功|接单成功|领取成功|已成功接手)[！!。\s]*$/.test(text);
      if (generic && otherSubmitted) { ambiguousSuccess.set(node, { text, at: Date.now() }); return false; }
      const previousAmbiguous = ambiguousSuccess.get(node);
      if (generic && previousAmbiguous?.text === text && job.createdAt <= previousAmbiguous.at) return false;
      const hit = (generic && !otherSubmitted) ||
        (job.ticketNo && text.includes(job.ticketNo) && /接手成功|接单成功|已分配给(你|您|我)/.test(text));
      return hit && changed(node) && visible(node);
    });
    return { rejected: rejected?.textContent.trim().slice(0, 120) || "", succeeded: succeeded?.textContent.trim().slice(0, 120) || "" };
  }

  function inspectPendingConfirmations() {
    clearTimeout(confirmationTimer);
    for (const job of [...pendingConfirmations]) {
      const { rejected, succeeded } = feedback(job);
      if (rejected) {
        if (/频繁|限流|操作太快|稍后再试/.test(rejected)) globalThis.grabAssistantPauseClaims?.(rejected);
        release(job, "页面提示：" + rejected);
      } else if (succeeded && Date.now() < job.expires) {
        release(job, "网站提示：" + succeeded, "网站提示接手成功", "confirmed");
      } else if (Date.now() >= job.expires) {
        release(job, "验证框已关闭，尚未确认接手成功，请查看后台工单归属。", "提交结果未确认");
      }
    }
    if (pendingConfirmations.size) confirmationTimer = setTimeout(inspectPendingConfirmations, 250);
  }

  function awaitConfirmation(job) {
    if (active !== job) return;
    active = null;
    clearTimeout(inspectTimer);
    if (job.input) job.input.readOnly = job.inputWasReadOnly;
    pendingConfirmations.add(job);
    status(job.dialog, "验证框已关闭，继续等待网站明确结果，不影响下一单识别。", "busy", "等待后台确认");
    inspectPendingConfirmations();
    queueMicrotask(() => globalThis.grabAssistantResumePending?.());
  }

  function inspect() {
    scheduled = false;
    clearTimeout(inspectTimer);
    const job = active;
    if (!lifecycle.alive() || !job || !automatic) return;
    if (job.submitted) {
      // 页面可能在关闭弹窗的同一轮更新中，将错误显示在全局提示里。
      const { rejected, succeeded } = feedback(job);
      if (rejected) {
        if (/频繁|限流|操作太快|稍后再试/.test(rejected)) globalThis.grabAssistantPauseClaims?.(rejected);
        release(job, "页面提示：" + rejected);
        return;
      }
      if (succeeded) {
        release(job, "网站提示：" + succeeded, "网站提示接手成功", "confirmed");
        return;
      }
      if (!visible(job.dialog) || job.href !== location.href) {
        awaitConfirmation(job);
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
    if (!job.started) {
      const { rejected } = feedback(job);
      if (rejected) {
        if (/频繁|限流|操作太快|稍后再试/.test(rejected)) globalThis.grabAssistantPauseClaims?.(rejected);
        release(job, "页面提示：" + rejected);
        return;
      }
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
    // 先处理接单前的确认框：点一次确认，然后继续等算术题验证框。
    const confirm = pendingConfirmTarget();
    if (confirm) {
      const clicks = job.confirmClicks || 0;
      // 第一次立即点；只有确认框没消失时才隔一段时间补点一次，最多两次。
      const due = clicks === 0 || Date.now() - (job.confirmAt || 0) >= CONFIRM_RETRY_MS;
      if (clicks < CONFIRM_MAX_CLICKS && due) {
        job.confirmClicks = clicks + 1;
        job.confirmAt = Date.now();
        trace(job, "confirm-dialog", { text: confirm.label, reason: "接单前确认框，自动点击「" + confirm.label + "」" });
        progress("检测到接单前确认框，正在自动确认…", "busy", QUEUE_LABEL + "已接管");
        confirm.button.click();
      }
      inspectTimer = setTimeout(inspect, 60);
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
        console.log(LOG + "已检测到接单验证框，开始本地 OCR");
        void verify(job, dialog, image, inputs[0]);
        return;
      }
    }
    // CSS 动画结束未必产生 DOM 变更，仅在当前新单任务等待弹窗时补查。
    inspectTimer = setTimeout(inspect, 100);
  }

  // 这里只记录接单前业务确认；它不代表验证码通过或已经接到工单。
  lifecycle.listen(document, "grab-assistant-review-confirmed", event => {
    const job = active;
    if (QUEUE_TAB !== "review" || !job || job.ticketNo !== event.detail || job.started || job.submitted) return;
    trace(job, "confirm-dialog", { text: "确定", reason: "已确认当前工单未上传截图，继续等待接单验证框" });
    progress("已确认接单提示，等待验证码…", "busy", QUEUE_LABEL + "已接管");
  });

  const observer = lifecycle.observe(() => {
    if (pendingConfirmations.size && !confirmationScheduled) {
      confirmationScheduled = true;
      queueMicrotask(() => { confirmationScheduled = false; inspectPendingConfirmations(); });
    }
    if (!active || scheduled) return;
    scheduled = true;
    queueMicrotask(inspect);
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });

  lifecycle.listen(document, "beforeinput", event => {
    if (active?.input === event.target && event.isTrusted) {
      event.preventDefault();
    }
  }, true);
  lifecycle.listen(document, "click", event => {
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
  lifecycle.onStop(() => {
    automatic = false;
    for (const job of new Set([active, ...pendingConfirmations])) {
      if (!job) continue;
      if (job.input) job.input.readOnly = job.inputWasReadOnly;
      const label = job.dialog?.querySelector('[data-grab-verification-status]');
      if (label) label.textContent = "插件已停用，本次自动验证已结束。";
    }
    active = null;
    pendingConfirmations.clear();
    const indicator = document.getElementById(INDICATOR_ID);
    if (indicator) indicator.style.display = "none";
  });
  globalThis.grabAssistantVerification = {
    // 供刷新逻辑判断：正在验证或等待验证框时不要刷新页面。
    busy() {
      return Boolean(active);
    },
    notify(message, tone = "busy", title = globalThis.grabAssistantQueue.label) {
      if (active) return false;
      progress(message, tone, title);
      return true;
    },
    // detectedAt：新单被发现的时刻（页面渲染或接口返回），用于统计端到端耗时。
    async apiResult(ticketNo, success, message) {
      const job = active;
      if (!job || job.ticketNo !== ticketNo || !job.apiTicketId || !lifecycle.alive()) return false;
      await release(job, message, success ? "网站接口确认接手成功" : "已交给人工", success ? "confirmed" : "failed");
      return true;
    },
    arm(ticketNo = "", detectedAt = 0, entry = null) {
      if (!lifecycle.alive() || !globalThis.grabAssistantMatchesQueue()) return false;
      if (active?.submitted && (!visible(active.dialog) || active.href !== location.href)) inspect();
      if (active) return false;
      clearTimeout(inspectTimer);
      const now = Date.now();
      const job = { href: location.href, ticketNo: String(ticketNo).slice(0, 80), createdAt: now,
        apiTicketId: /^[1-9]\d{0,15}$/.test(String(entry?.apiTicketId || "")) ? String(entry.apiTicketId) : "",
        detectedAt: Number.isFinite(detectedAt) && detectedAt > 0 && detectedAt <= now ? detectedAt : now,
        expires: now + 10000, started: false,
        feedbackBeforeSubmit: new Map(feedbackNodes().map(node => [node, { text: node.textContent.trim(), visible: visible(node) }])) };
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
          console.log(LOG + "当前为手动验证模式");
          progress("当前为手动验证模式", "notice", "等待人工验证");
          return;
        }
        progress("已发现新单，等待验证框…", "busy", QUEUE_LABEL + "已接管");
        inspect();
      });
      return true;
    }
  };
})();
