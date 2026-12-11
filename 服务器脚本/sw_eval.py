#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Evaluate an expression in the extension's service worker (or a named target).

usage: python3 sw_eval.py "<js expr>" [--type service_worker|background_page|page]
"""
import json, sys

sys.path.insert(0, "/home/ubuntu/grab")
from cdp import CDP, http_json  # noqa: E402


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 2
    expr = args[0]
    want = "service_worker"
    i = 1
    while i < len(args):
        if args[i] == "--type":
            want = args[i + 1]; i += 2
        else:
            print("unknown arg " + args[i]); return 2
    targets = [t for t in http_json("/json/list") if t.get("type") == want and "hgeinni" in t.get("url", "")]
    if not targets:
        print("找不到目标 %s: %s" % (want, [(t.get("type"), t.get("url", "")[:40]) for t in http_json("/json/list")]))
        return 1
    t = targets[0]
    cdp = CDP(t["webSocketDebuggerUrl"])
    cdp.call("Runtime.enable")
    cdp.pump(0.4)
    print(json.dumps(cdp.evaluate(expr), ensure_ascii=False))
    cdp.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
