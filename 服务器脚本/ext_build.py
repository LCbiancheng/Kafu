#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Extension build checker / reloader.

Chrome caches the extension's Service Worker scripts in the profile
(`Default/Service Worker/ScriptCache`). Editing files on disk and even
restarting Chrome does NOT refresh them: the SW keeps running the code it was
first installed with. Content scripts, by contrast, are read from disk on every
page load -- so it is possible for take.js to be new while queue-clock.js is
stale, which makes the 500ms polling silently run at 4000ms.

usage:
  python3 ext_build.py verify            # compare loaded SW code with disk
  python3 ext_build.py reload            # force chrome.runtime.reload() + page reload, then verify
"""
import json, os, sys, time

sys.path.insert(0, "/home/ubuntu/grab")
from cdp import CDP, http_json, page_tab  # noqa: E402

EXT_DIR = "/home/ubuntu/grab/需核对"
SW_FILES = ["background.js", "queue-clock.js", "monitor-recovery.js", "scope.js"]


def ext_targets(kind, path_part=""):
    out = []
    for t in http_json("/json/list"):
        if t.get("type") == kind and "hgeinni" in t.get("url", "") and path_part in t.get("url", ""):
            out.append(t)
    return out


def sw_target():
    t = ext_targets("service_worker")
    return t[0] if t else None


def loaded_sources(cdp):
    cdp.call("Debugger.enable")
    cdp.pump(1.2)
    found = {}
    for m in cdp.events:
        if m.get("method") != "Debugger.scriptParsed":
            continue
        p = m["params"]
        url = p.get("url", "")
        if "chrome-extension://" not in url:
            continue
        name = url.rsplit("/", 1)[-1]
        if name not in SW_FILES:
            continue
        msg = cdp.call("Debugger.getScriptSource", {"scriptId": p["scriptId"]})
        found[name] = msg["result"]["scriptSource"]
    return found


def verify(verbose=True):
    t = sw_target()
    if not t:
        print("✗ 找不到扩展 Service Worker（插件未加载或已休眠）")
        return False
    cdp = CDP(t["webSocketDebuggerUrl"])
    try:
        srcs = loaded_sources(cdp)
        info = cdp.evaluate("JSON.stringify(globalThis.grabAssistantQueueClockInfo || null)")
    finally:
        cdp.close()

    ok = True
    for name in SW_FILES:
        disk_path = os.path.join(EXT_DIR, name)
        if not os.path.exists(disk_path):
            continue
        with open(disk_path, encoding="utf-8") as handle:
            disk = handle.read()
        loaded = srcs.get(name)
        if loaded is None:
            print("  %-20s 磁盘 %5d 字符  未解析（跳过）" % (name, len(disk)))
            continue
        same = loaded == disk
        ok = ok and same
        print("  %-20s 磁盘 %5d 字符 运行中 %5d 字符  %s" % (name, len(disk), len(loaded), "✓ 一致" if same else "✗ 不一致（旧代码）"))
    print("  后台时钟信息: %s" % info)
    return ok


def reload_extension():
    t = sw_target()
    if not t:
        print("✗ 找不到扩展 Service Worker")
        return False
    cdp = CDP(t["webSocketDebuggerUrl"])
    try:
        cdp.evaluate("chrome.runtime.reload(); 'sent'")
    except Exception:
        pass  # 上下文会随重载销毁，收不到回包是正常的
    finally:
        try:
            cdp.close()
        except Exception:
            pass
    print("  已请求扩展重载，等待 Service Worker 重新注册…")
    for _ in range(20):
        time.sleep(1)
        if sw_target():
            break
    return True


def reload_page():
    t = page_tab("tab=check")
    if not t:
        print("  （队列页未打开，跳过页面刷新）")
        return
    cdp = CDP(t["webSocketDebuggerUrl"])
    try:
        cdp.call("Page.enable")
        cdp.call("Page.reload")
    finally:
        cdp.close()
    print("  已刷新队列页")


def wait_for_content_script(seconds=25):
    end = time.time() + seconds
    while time.time() < end:
        t = page_tab("tab=check")
        if t:
            try:
                cdp = CDP(t["webSocketDebuggerUrl"])
                try:
                    cdp.call("Runtime.enable")
                    cdp.pump(0.5)
                    for m in cdp.events:
                        if m.get("method") == "Runtime.executionContextCreated":
                            c = m["params"]["context"]
                            if (c.get("auxData") or {}).get("isDefault"):
                                continue
                            if not c.get("origin", "").startswith("chrome-extension://"):
                                continue
                            if cdp.evaluate("typeof globalThis.grabAssistantPollDiagnostics", c["id"]) == "function":
                                return True
                finally:
                    cdp.close()
            except Exception:
                pass
        time.sleep(1)
    return False


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else "verify"
    if action == "reload":
        reload_extension()
        time.sleep(3)
        reload_page()
        ready = wait_for_content_script()
        print("  内容脚本: %s" % ("✓ 已就绪" if ready else "✗ 未注入"))
    print("=== 构建校验 ===")
    ok = verify()
    print("结果: %s" % ("✓ 运行代码与磁盘一致" if ok else "✗ 运行的是旧代码，需要 reload 扩展"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
