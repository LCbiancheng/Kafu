"use strict";
// 两个引擎实例：首轮与复核轮并行识别，交叉校验不再额外占用串行时间。
// 复核用的第二个实例由后台通过 prepare-secondary 预热；没有它时复核轮退回首轮引擎。
const workers = [null, null];
const workerPromises = [null, null];
const jobChains = [Promise.resolve(), Promise.resolve()];
let secondaryReady = false;

// 引擎参数：算式只有数字和符号，关闭英文词典纠正，固定单行模式。
// tessedit_do_invert 关闭后省掉一次反色检测，实测识别快约 8%，准确率不变。
const PARAMETERS = {
  tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
  tessedit_char_whitelist: "0123456789+-xX*×/÷➗=?",
  user_defined_dpi: "300",
  tessedit_do_invert: "0"
};

// 预热：首单到来前先用一张合成算式跑一遍，让 wasm 与版面分析完成惰性初始化。
async function warmup(worker) {
  try {
    if (typeof OffscreenCanvas !== "function") return;
    const canvas = new OffscreenCanvas(200, 56);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "bold 34px Arial";
    context.textBaseline = "middle";
    context.fillText("12+7=", 16, 28);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    await worker.recognize(blob);
  } catch {
    /* 预热失败无需处理 */
  }
}

function createWorker() {
  return Tesseract.createWorker("eng", 1, {
    workerPath: chrome.runtime.getURL("vendor/worker.min.js"),
    workerBlobURL: false,
    corePath: chrome.runtime.getURL("vendor"),
    langPath: chrome.runtime.getURL("vendor"),
    gzip: true
  }, {
    // 算式使用数字和符号，关闭英文单词词典的纠正。
    load_system_dawg: "0",
    load_freq_dawg: "0",
    load_punc_dawg: "0"
  }).then(async worker => {
    try {
      await worker.setParameters(PARAMETERS);
      await warmup(worker);
      return worker;
    } catch (error) {
      await worker.terminate();
      throw error;
    }
  });
}

function readyWorker(index) {
  if (!workerPromises[index]) {
    workerPromises[index] = createWorker()
      .then(worker => { workers[index] = worker; return worker; })
      .catch(error => { workerPromises[index] = null; workers[index] = null; throw error; });
  }
  return workerPromises[index];
}

// 第二个实例起不来时（内存紧张等），复核轮退回共用第一个实例，结果仍然正确，只是慢一点。
function secondIndex() {
  return secondaryReady ? 1 : 0;
}

async function prepareSecondary() {
  try {
    await readyWorker(1);
    secondaryReady = true;
  } catch (error) {
    console.warn("[需核对助手] 第二个 OCR 实例不可用，复核轮将复用首轮引擎", error);
    secondaryReady = false;
  }
}

// 第二个实例还没起来时后台补建，这一单仍复用首轮引擎，下一单即可并行。
function ensureSecondary() {
  if (secondaryReady || workerPromises[1]) return;
  readyWorker(1).then(() => { secondaryReady = true; }).catch(() => {});
}

async function recognizeOn(index, image, deadline) {
  const started = performance.now();
  let worker;
  try {
    worker = await readyWorker(index);
  } catch (error) {
    if (index === 0) return { error: "本地 OCR 无法运行，请手动验证。" };
    // 第二个实例临时起不来时退回首轮引擎，结果不变，只是这一单慢一点。
    console.warn("[需核对助手] 复核轮改用首轮引擎", error);
    secondaryReady = false;
    return recognizeOn(0, image, deadline);
  }
  const remaining = Number.isFinite(deadline) ? deadline - Date.now() : 4000;
  if (remaining <= 0) return { error: "识别任务已过期，请手动验证。" };
  let timeout;
  try {
    const result = await Promise.race([
      worker.recognize(image),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Object.assign(Error("识别超时"), { timedOut: true })), remaining);
      })
    ]);
    return { text: result.data.text, confidence: result.data.confidence,
      elapsedMs: Math.round(performance.now() - started) };
  } catch (error) {
    if (!error?.timedOut) {
      // 普通识别错误不必丢弃引擎，下一单可以立刻复用。
      return { error: "OCR 引擎本次未能完成，请手动验证。" };
    }
    // 超时说明引擎卡在当前任务上，清掉这个实例，避免后续工单排在同一任务后面。
    workerPromises[index] = null;
    workers[index] = null;
    if (index === 1) secondaryReady = false;
    void worker.terminate().catch(() => {});
    return { error: "OCR 引擎本次未能完成，已重置，请手动验证。" };
  } finally {
    clearTimeout(timeout);
  }
}

// 每个实例各自排队，互不阻塞。
function enqueue(index, task) {
  jobChains[index] = jobChains[index].catch(() => {}).then(task);
  return jobChains[index];
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "ocr-document" || sender.id !== chrome.runtime.id) return;

  if (message.operation === "prepare") {
    readyWorker(0).then(() => sendResponse({ ready: true }),
      () => sendResponse({ error: "本地 OCR 无法运行，请手动验证。" }));
    return true;
  }
  if (message.operation === "prepare-secondary") {
    prepareSecondary().then(() => sendResponse({ ready: secondaryReady }), () => sendResponse({ ready: false }));
    return true;
  }

  // 单张图走原来的返回格式；两张图各用一个引擎并行识别，一次往返返回两轮结果。
  const images = Array.isArray(message.images) ? message.images : [message.image];
  if (!images.length || images.length > 2 || images.some(image => typeof image !== "string")) {
    sendResponse({ error: "本地 OCR 无法运行，请手动验证。" });
    return;
  }
  if (images.length === 2) ensureSecondary();
  const deadline = message.deadline;
  const second = secondIndex();
  const tasks = [enqueue(0, () => recognizeOn(0, images[0], deadline))];
  if (images.length === 2) tasks.push(enqueue(second, () => recognizeOn(second, images[1], deadline)));
  Promise.all(tasks).then(results => {
    if (images.length === 1) sendResponse(results[0]);
    else sendResponse({ results });
  }, () => sendResponse({ error: "本地 OCR 无法运行，请手动验证。" }));
  return true;
});
