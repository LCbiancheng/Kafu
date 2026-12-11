#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按工单号输出完整阶段时间轴（不过滤任何阶段），用于复盘「到底走了哪条路、卡在哪」。

用法: python3 path_audit.py [小时数]
"""
import json, subprocess, sys, collections

HOURS = float(sys.argv[1]) if len(sys.argv) > 1 else 6
EXPR = (
    "(async()=>{if(typeof globalThis.grabAssistantPollDiagnostics!==\"function\") return null;"
    "const s=await chrome.storage.local.get(\"recentActivity\");"
    "return JSON.stringify((s.recentActivity||[]).filter(e=>Date.now()-e.at<%d));})()" % int(HOURS * 3600000)
)
out = subprocess.run([sys.executable, "/home/ubuntu/grab/srv_eval.py", EXPR, "--only", "plugin"],
                     capture_output=True, text=True, timeout=120).stdout
payload = None
for line in out.splitlines():
    if "] " in line:
        try:
            value = json.loads(line.split("] ", 1)[1])
        except Exception:
            continue
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except Exception:
                continue
        if isinstance(value, list):
            payload = value
if payload is None:
    print("no activity")
    sys.exit(1)

by_ticket = collections.defaultdict(list)
for rec in payload:
    key = rec.get("ticketNo") or "(no-ticket)"
    by_ticket[key].append(rec)

for ticket, records in by_ticket.items():
    if ticket == "(no-ticket)":
        continue
    records.sort(key=lambda r: r.get("at") or 0)
    print("=== %s ===" % ticket)
    base = records[0].get("at") or 0
    for rec in records:
        import datetime
        stamp = datetime.datetime.utcfromtimestamp((rec.get("at") or 0) / 1000).strftime("%H:%M:%S.%f")[:-3]
        delta = int((rec.get("at") or 0) - base)
        text = (rec.get("text") or rec.get("reason") or "")[:60]
        print("  %s %+6dms  %-16s %s" % (stamp, delta, rec.get("phase", ""), text))
