"use strict";

(() => {
  const QUEUE_FIELDS = [
    "enqueuedAt", "enqueueAt", "enterAt", "enteredAt", "queueAt", "queuedAt",
    "enqueued_at", "entered_at", "queued_at", "enterTime", "enteredTime",
    "queueTime", "queuedTime", "pushAt", "pushTime", "arriveAt", "arrivedAt"
  ];
  const WAIT_MS_FIELDS = ["waitMs", "waitingMs", "waitMilliseconds", "elapsedMs"];
  const WAIT_SECONDS_FIELDS = ["waitSeconds", "waitingSeconds", "waitedSeconds", "waitSec", "waitingSec", "elapsedSeconds", "elapsedSec", "pendingSeconds"];
  function text(value) {
    return typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";
  }
  function number(item) { return text(item?.ticketNo ?? item?.no ?? item?.number ?? item?.code); }
  function id(item) { return text(item?.id ?? item?.ticketId) || number(item); }
  function numeric(value) {
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) return NaN;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }
  function enteredAt(item, snapshot) {
    for (const field of QUEUE_FIELDS) {
      const value = item[field];
      const n = numeric(value);
      const at = Number.isFinite(n) ? n * (n < 1e12 ? 1000 : 1)
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) ? Date.parse(value) : NaN;
      if (at > 0 && at <= snapshot.receivedAt + 5000) return Math.min(at, snapshot.receivedAt);
    }
    for (const field of WAIT_MS_FIELDS) {
      const wait = numeric(item[field]);
      if (Number.isFinite(wait)) return snapshot.requestedAt - wait;
    }
    for (const field of WAIT_SECONDS_FIELDS) {
      const wait = numeric(item[field]);
      if (Number.isFinite(wait)) return snapshot.requestedAt - (wait + 1) * 1000;
    }
    // createdAt 是工单创建时间，不能代表进入待审核/需核对队列的时间。
    return null;
  }

  class QueueSelection {
    constructor({ maxAgeMs = 120000, domWaitMs = 8000, note = () => {}, onDrop = () => {} } = {}) {
      this.maxAgeMs = maxAgeMs;
      this.domWaitMs = domWaitMs;
      this.note = note;
      this.onDrop = onDrop;
      this.seen = new Set();
      this.candidates = new Map();
      this.invalid = new Set();
      this.latestAt = null;
      this.pending = null;
      this.sequence = 0;
      this.stats = { total: 0, unassigned: 0 };
    }
    drop(key, reason) {
      const candidate = this.candidates.get(key);
      if (!candidate) return;
      this.candidates.delete(key);
      if (this.pending === candidate) this.pending = null;
      this.note("skipped", { ticketNo: candidate.number, reason });
      this.onDrop(candidate);
    }
    clear(reason) {
      for (const key of [...this.candidates.keys()]) this.drop(key, reason);
    }
    attempted(candidate) {
      candidate.attempted = true;
      this.candidates.delete(candidate.id);
      if (this.pending === candidate) this.pending = null;
    }
    target(now = Date.now()) {
      for (const candidate of [...this.candidates.values()]) {
        if (now - candidate.at > this.maxAgeMs || now - candidate.observedAt > this.maxAgeMs) {
          this.drop(candidate.id, "新单等待已超过两分钟");
        }
      }
      if (this.pending && now >= this.pending.deadline) this.drop(this.pending.id, "等待可点击接手按钮已超时");
      const best = [...this.candidates.values()].filter(item => item.available !== false).sort((a, b) => b.at - a.at || a.sequence - b.sequence)[0] || null;
      if (best !== this.pending) {
        if (this.pending) this.pending.deadline = null;
        this.pending = best;
        if (best) best.deadline = now + this.domWaitMs;
      }
      return this.pending;
    }
    update(snapshot) {
      const byId = new Map();
      const byNumber = new Map();
      const ambiguous = new Set();
      for (const item of snapshot.items) {
        if (!item || typeof item !== "object") continue;
        const key = id(item), label = number(item);
        if (!key) continue;
        if (byId.has(key) && number(byId.get(key)) !== label) ambiguous.add(key);
        byId.set(key, item);
        if (label) {
          if (byNumber.has(label) && byNumber.get(label) !== key) {
            ambiguous.add(key);
            ambiguous.add(byNumber.get(label));
          }
          byNumber.set(label, key);
        }
      }
      this.stats = { total: byId.size, unassigned: [...byId.values()].filter(item => item.assignedAdminId == null).length };
      if (this.latestAt === null) {
        for (const key of byId.keys()) this.seen.add(key);
        this.latestAt = snapshot.receivedAt;
        this.note("baseline", { reason: "监控已就绪；启动时已有 " + snapshot.items.length + " 单不自动接手" });
        return;
      }
      for (const candidate of [...this.candidates.values()]) {
        const item = byId.get(candidate.id);
        if (!item || ambiguous.has(candidate.id)) {
          if (candidate.available !== false) {
            candidate.available = false;
            this.note("row-wait", { ticketNo: candidate.number, reason: "目标暂不在快照中或编号重复，等待重新核实，不点击" });
            this.onDrop(candidate);
          }
        } else if (item.assignedAdminId != null || number(item) !== candidate.number) {
          this.drop(candidate.id, "目标已被接手或编号发生变化");
        } else {
          candidate.available = true;
        }
      }
      for (const [key, item] of byId) {
        if (this.seen.has(key)) continue;
        const label = number(item);
        if (ambiguous.has(key) || !label) {
          if (!this.invalid.has(key)) {
            this.invalid.add(key);
            this.note("skipped", { ticketNo: label, reason: "编号缺失或不唯一，等待后续快照补全" });
          }
          continue;
        }
        this.invalid.delete(key);
        this.seen.add(key);
        if (item.assignedAdminId != null) {
          this.note("skipped", { ticketNo: label, reason: "队列标记该工单已有处理人，不自动点击", text: "assignedAdminId=" + String(item.assignedAdminId).slice(0, 40) });
          continue;
        }
        const queueAt = enteredAt(item, snapshot);
        const at = queueAt ?? snapshot.receivedAt;
        if (snapshot.receivedAt - at > this.maxAgeMs) {
          this.note("skipped", { ticketNo: label, reason: "明确的入队等待时间已超过两分钟" });
          continue;
        }
        const candidate = { id: key, number: label, at, observedAt: snapshot.receivedAt, sequence: ++this.sequence, reserved: false, attempted: false, deadline: null };
        this.candidates.set(key, candidate);
        this.note("target-found", { ticketNo: label, reason: queueAt === null ? "监控基线后首次出现，创建时间不作为入队时间" : "监控基线后首次出现，入队时间有效" });
      }
      const candidate = this.target(snapshot.receivedAt);
      if (candidate) this.latestAt = Math.max(this.latestAt, candidate.at);
    }
  }
  QueueSelection.enteredAt = enteredAt;
  globalThis.GrabAssistantQueueSelection = QueueSelection;
})();
