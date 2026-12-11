#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Evaluate an expression in every execution context of the queue page.

usage: python3 srv_eval.py "<js expr>" [--tab check] [--only plugin|main]
"""
import json, sys

sys.path.insert(0, "/home/ubuntu/grab")
from cdp import CDP, page_tab  # noqa: E402


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 2
    expr = args[0]
    tab, only = "check", "all"
    i = 1
    while i < len(args):
        if args[i] == "--tab":
            tab = args[i + 1]; i += 2
        elif args[i] == "--only":
            only = args[i + 1]; i += 2
        else:
            print("unknown arg " + args[i]); return 2
    t = page_tab("tab=" + tab)
    if not t:
        print("页面未打开")
        return 1
    cdp = CDP(t["webSocketDebuggerUrl"])
    cdp.call("Runtime.enable")
    cdp.pump(0.6)
    ctxs = {}
    for msg in cdp.events:
        if msg.get("method") == "Runtime.executionContextCreated":
            c = msg["params"]["context"]
            ctxs[c["id"]] = c
    for cid, c in sorted(ctxs.items()):
        aux = c.get("auxData") or {}
        is_plugin = not aux.get("isDefault")
        if only == "main" and not aux.get("isDefault"):
            continue
        if only == "plugin" and aux.get("isDefault"):
            continue
        val = cdp.evaluate(expr, cid)
        print("[ctx %s %s %s] %s" % (cid, c.get("origin", "")[:60], "插件" if is_plugin else "主", json.dumps(val, ensure_ascii=False)))
    cdp.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
