#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""One-shot online health report for the grab assistant."""
import json, os, sys, time
sys.path.insert(0, "/home/ubuntu/grab")
from cdp import CDP, http_json, page_tab

EXT_DIR = "/home/ubuntu/grab/需核对"
SW_FILES = ["background.js", "queue-clock.js", "monitor-recovery.js", "scope.js"]

def sw_target():
    for t in http_json("/json/list"):
        if t.get("type") == "service_worker" and "hgeinni" in t.get("url", ""):
            return t
    return None

def build_state():
    t = sw_target()
    if not t:
        return {"clock": None, "mismatch": ["no service worker"]}
    c = CDP(t["webSocketDebuggerUrl"])
    try:
        c.call("Debugger.enable"); c.pump(1.0)
        found = {}
        for m in c.events:
            if m.get("method") != "Debugger.scriptParsed": continue
            p = m["params"]; url = p.get("url", "")
            name = url.rsplit("/", 1)[-1]
            if "chrome-extension://" not in url or name not in SW_FILES: continue
            src = c.call("Debugger.getScriptSource", {"scriptId": p["scriptId"]})["result"]["scriptSource"]
            found[name] = len(src)
        info = c.evaluate("JSON.stringify(globalThis.grabAssistantQueueClockInfo || null)")
    finally:
        c.close()
    bad = []
    for name in SW_FILES:
        path = os.path.join(EXT_DIR, name)
        if not os.path.exists(path): continue
        disk = len(open(path, encoding="utf-8").read())
        if name in found and found[name] != disk: bad.append("%s=%d/%d" % (name, found[name], disk))
    return {"clock": json.loads(info) if info else None, "mismatch": bad}

def page_state():
    t = page_tab("tab=check")
    if not t: return {"error": "no queue page"}
    c = CDP(t["webSocketDebuggerUrl"])
    try:
        c.call("Runtime.enable"); c.pump(0.5)
        main = plugin = None
        for m in c.events:
            if m.get("method") != "Runtime.executionContextCreated": continue
            ctx = m["params"]["context"]
            if (ctx.get("auxData") or {}).get("isDefault"): main = ctx["id"]
            elif ctx.get("origin", "").startswith("chrome-extension://"):
                if c.evaluate("typeof globalThis.grabAssistantPollDiagnostics", ctx["id"]) == "function":
                    plugin = ctx["id"]
        out = {}
        if main:
            out["queues"] = json.loads(c.evaluate(
                "(async()=>{const q=async t=>{const r=await fetch('/api/admin/queue?tab='+t,{credentials:'same-origin',cache:'no-store'});"
                "const j=await r.json();return (j.items||j.data||[]).length;};"
                "return JSON.stringify({check:await q('check'),review:await q('review')});})()", main) or "{}")
            out["monitor"] = c.evaluate("(document.getElementById('grab-assistant-check-recognition-status')||{}).innerText||''", main)
        if plugin:
            out["diag"] = json.loads(c.evaluate(
                "JSON.stringify((()=>{const d=globalThis.grabAssistantPollDiagnostics?grabAssistantPollDiagnostics():null;"
                "const w=localStorage.getItem('grab-assistant-warm-captcha-v1');"
                "return {alive:d&&d.alive,mode:d&&d.polling&&d.polling.mode,ms:d&&d.intervalMs,"
                "fetches:d&&d.stats&&d.stats.fetches,errs:d&&d.stats&&d.stats.fetchErrors,"
                "warmAge:w?Date.now()-JSON.parse(w).at:null,lastError:d&&d.stats&&d.stats.lastError,"
                "stateError:d&&d.state&&d.state.error,lastSuccessAgoMs:d&&d.state&&d.state.lastSuccessAgoMs};})())", plugin) or "{}")
        return out
    finally:
        c.close()

def main():
    t0 = time.time()
    b = build_state()
    p = page_state()
    d = p.get("diag") or {}
    q = p.get("queues") or {}
    mon = (p.get("monitor") or "").replace("\n", " ").strip()
    issues = []
    if b["mismatch"]: issues.append("运行代码≠磁盘:" + ",".join(b["mismatch"]))
    if not (b["clock"] or {}).get("intervalMs") == 500: issues.append("后台时钟=" + str(b["clock"]))
    if not d.get("alive"): issues.append("页面脚本已停")
    if d.get("ms") != 500: issues.append("页面轮询=" + str(d.get("ms")))
    if d.get("mode") != "background": issues.append("轮询模式=" + str(d.get("mode")))
    # fetchErrors 是页面加载以来的累计值，网页成功查询后也不会归零。
    # 以前按 errs>=5 判异常，导致长期运行必然被看门狗反复重启（每次重启清 0，
    # 过一阵又累计到 5）。改为只看「现在是否还在出错 / 最近是否成功查过单」。
    errs = int(d.get("errs") or 0)
    state_error = str(d.get("stateError") or "")
    since_ok = d.get("lastSuccessAgoMs")
    if state_error and not isinstance(since_ok, (int, float)):
        issues.append("尚无成功查单记录（%s）" % state_error)
    elif isinstance(since_ok, (int, float)) and since_ok > 15000:
        issues.append("查单已 %.0f 秒未成功%s" % (
            since_ok / 1000, ("（%s）" % state_error) if state_error else ""))
    # 状态条可能被最近一次接单结果覆盖（例如「该工单已被 xx 接手」），
    # 只要页面脚本活着、在后台时钟驱动下持续查询，就不再判定为异常。
    if not d.get("alive") or d.get("mode") != "background" or d.get("ms") != 500:
        if "监控" not in mon: issues.append("监控状态异常:" + mon[:40])
    if q.get("review"): issues.append("待审核队列有单:%s" % q.get("review"))
    print("时间 %s  用时 %.1fs" % (time.strftime("%H:%M:%S"), time.time()-t0))
    print("队列 check=%s review=%s | 监控: %s" % (q.get("check"), q.get("review"), mon[:36]))
    print("后台时钟=%s 页面轮询=%sms 模式=%s 查询累计=%s 错误=%s 预解验证码=%sms" % (
        (b["clock"] or {}).get("intervalMs"), d.get("ms"), d.get("mode"), d.get("fetches"), d.get("errs"),
        round(d["warmAge"]) if d.get("warmAge") is not None else None))
    print("构建一致=%s" % ("是" if not b["mismatch"] else "否 " + str(b["mismatch"])))
    note = ("（累计瞬时超时 %d 次）" % errs) if errs > 0 else ""
    print("结论: %s%s" % (("✓ 正常" if not issues else "✗ " + "；".join(issues)), note))
    return 0 if not issues else 1

if __name__ == "__main__":
    sys.exit(main())
