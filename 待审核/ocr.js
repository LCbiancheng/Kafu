"use strict";
let workerPromise;
let jobs = Promise.resolve();

async function readyWorker() {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker("eng", 1, {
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
        await worker.setParameters({
          tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
          tessedit_char_whitelist: "0123456789+-xX*×/÷➗=?",
          user_defined_dpi: "300"
        });
        return worker;
      } catch (error) {
        await worker.terminate();
        throw error;
      }
    }).catch(error => { workerPromise = null; throw error; });
  }
  return workerPromise;
}

async function recognize(image, deadline) {
  const started = performance.now();
  const worker = await readyWorker();
  const remaining = Number.isFinite(deadline) ? deadline - Date.now() : 4000;
  if (remaining <= 0) return { error: "识别任务已过期，请手动验证。" };
  let timeout;
  try {
    const result = await Promise.race([
      worker.recognize(image),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("识别超时")), remaining);
      })
    ]);
    return { text: result.data.text, confidence: result.data.confidence,
      elapsedMs: Math.round(performance.now() - started) };
  } catch {
    // 清掉失效或卡住的实例，避免后续工单始终排在同一任务后面。
    workerPromise = null;
    void worker.terminate().catch(() => {});
    return { error: "OCR 引擎本次未能完成，已重置，请手动验证。" };
  } finally {
    clearTimeout(timeout);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "ocr-document" || sender.id !== chrome.runtime.id) return;
  jobs = jobs.catch(() => {}).then(async () => {
    try {
      if (message.operation === "prepare") {
        await readyWorker();
        sendResponse({ ready: true });
      } else if (Number.isFinite(message.deadline) && Date.now() >= message.deadline) {
        sendResponse({ error: "识别任务已过期，请手动验证。" });
      } else {
        sendResponse(await recognize(message.image, message.deadline));
      }
    }
    catch { sendResponse({ error: "本地 OCR 无法运行，请手动验证。" }); }
  });
  return true;
});
