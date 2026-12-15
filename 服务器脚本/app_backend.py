#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""macOS 客户端后端：一次调用返回「状态 + 每一单的延迟明细」。

用法:
  python3 app_backend.py            # JSON 状态
  python3 app_backend.py start      # 启动抢单后返回 JSON
  python3 app_backend.py stop       # 停止抢单后返回 JSON
"""
import json, re, subprocess, sys, time, datetime, collections, urllib.request

GRAB = "/home/ubuntu/grab"
sys.path.insert(0, GRAB)

EXPR = (
    "(async()=>{"
    "const g=await chrome.storage.local.get('recentActivity');"
    "const d=globalThis.grabAssistantPollDiagnostics?grabAssistantPollDiagnostics():null;"
    "const w=localStorage.getItem('grab-assistant-warm-captcha-v1');"
    "const pool=JSON.parse(localStorage.getItem('grab-assistant-warm-pool-v1')||'[]');"
    "const tk=globalThis.grabAssistantTokens?grabAssistantTokens():null;"
    "const gd=globalThis.grabAssistantGuardMode?grabAssistantGuardMode():null;"
    "const qs=async t=>{const r=await fetch('/api/admin/queue?tab='+t,{credentials:'same-origin',cache:'no-store'});"
    "const j=await r.json();return (j.items||[]).length};"
    "const lg=async()=>{try{const r=await fetch('/api/admin/queue?tab=check',{credentials:'same-origin',cache:'no-store'});"
    "return !(r.status===401||(r.redirected&&new URL(r.url).pathname==='/admin/login'));}catch(e){return false;}};"
    "return JSON.stringify({diag:{alive:d&&d.alive,mode:d&&d.polling&&d.polling.mode,ms:d&&d.intervalMs,"
    "fetches:d&&d.stats&&d.stats.fetches,errs:d&&d.stats&&d.stats.fetchErrors,lastError:d&&d.stats&&d.stats.lastError,"
    "warmAge:w?Date.now()-JSON.parse(w).at:null},tokens:tk,pool:(pool||[]).length,guard:gd,"
    "queues:{check:await qs('check'),review:await qs('review')},loginOk:await lg(),activity:(g.recentActivity||[])})})()"
)

ADMINS = {"17": "客服无感", "54": "客服四季豆", "47": "我们", "55": "客服小羊",
          "16": "客服16", "45": "客服45"}


def sh(cmd, timeout=60):
    try:
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return p.stdout.strip()
    except Exception:
        return ""


def active(unit):
    return sh("systemctl is-active " + unit, 10) or "unknown"


def page_snapshot():
    try:
        out = subprocess.run([sys.executable, GRAB + "/srv_eval.py", EXPR, "--only", "plugin"],
                             capture_output=True, text=True, timeout=120).stdout
    except Exception:
        return {}
    for line in out.splitlines():
        if "] " not in line:
            continue
        try:
            val = json.loads(line.split("] ", 1)[1])
            if isinstance(val, str):
                val = json.loads(val)
            if isinstance(val, dict):
                return val
        except Exception:
            pass
    return {}


def ts_ms(text, year):
    m = re.search(r"(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})", text or "")
    if not m:
        return None
    mo, d, h, mi, se, ms = map(int, m.groups())
    try:
        return int(datetime.datetime(year, mo, d, h, mi, se, ms * 1000,
                                     tzinfo=datetime.timezone.utc).timestamp() * 1000)
    except Exception:
        return None


def build_tickets(activity):
    year = time.gmtime().tm_year
    kinds = collections.OrderedDict()
    storms = {}
    for e in sorted(activity, key=lambda x: x.get("at") or 0):
        no = str(e.get("ticketNo") or "")
        if no.startswith("ID"):
            storms.setdefault(no[2:], []).append(e)
            continue
        if not no.startswith("TP"):
            continue
        rec = kinds.setdefault(no, {"no": no, "phases": []})
        rec["phases"].append(e)
        text = (e.get("text") or "") + " " + (e.get("reason") or "")
        if e.get("phase") == "new-item":
            rec.setdefault("assigned", None)
            m = re.search(r"assigned=(\d+|null)", text)
            if m and m.group(1) != "null":
                rec["assigned"] = m.group(1)
            q = ts_ms(text, year)
            if q and "queuedAt" not in rec:
                rec["queuedAt"] = q
            c = ts_ms(text.split("create=", 1)[1], year) if "create=" in text else None
            if c and "createdAt" not in rec:
                rec["createdAt"] = c
        if e.get("phase") == "claim-next-ok":
            rec["winAt"] = e.get("at")
            m = re.search(r"第 (\d+) 发，(\d+)ms", text)
            if m:
                rec["shot"] = int(m.group(1))
                rec["sinceMs"] = int(m.group(2))
            m = re.search(r"id=(\d+)", text)
            if m:
                rec["id"] = m.group(1)
            rec["reason"] = e.get("reason") or ""
        if e.get("phase") == "target-found":
            m = re.search(r"接口ID=(\d+)", text)
            if m:
                rec["id"] = m.group(1)
        if e.get("phase") == "skip-worked":
            rec["skippedByRule"] = e.get("at")
            rec["skipReason"] = e.get("reason") or ""
            m = re.search(r"assigned=(\d+)", text)
            if m:
                rec["assigned"] = m.group(1)

    out = []
    for no, r in kinds.items():
        win_at = r.get("winAt")
        queued = r.get("queuedAt")
        lost_at = None
        if not win_at:
            for e in r["phases"]:
                if e.get("phase") in ("skipped", "new-item"):
                    t = (e.get("text") or "") + " " + (e.get("reason") or "")
                    m = re.search(r"assigned=(\d+)", t)
                    if m:
                        lost_at = e.get("at")
                        r["assigned"] = m.group(1)
                        break
        if win_at:
            result = "win"
            mark = win_at
        elif r.get("skippedByRule"):
            result = "skip"
            mark = r.get("skippedByRule")
        elif lost_at:
            result = "lost"
            mark = lost_at
        else:
            result = "watch"
            mark = r["phases"][-1].get("at")
        # 只有「入队后 5 秒内就发现被接手」才算真正的竞争失败；
        # 老单是后来才被我们看到的，那个差值（几分钟到几小时）不是延迟，不能显示。
        lat = (mark - queued) if (mark and queued) else None
        stale = False
        if lat is not None and lat > 5000:
            lat = None
            stale = True
        entry = {
            "no": no,
            "createdAt": r.get("createdAt"),
            "queuedAt": queued,
            "result": result,
            "markAt": mark,
            "latencyMs": lat,
            "stale": stale,
            "competitor": ADMINS.get(str(r.get("assigned") or ""), (("客服" + str(r.get("assigned"))) if r.get("assigned") else "")),
            "shot": r.get("shot"),
            "sinceMs": r.get("sinceMs"),
            "reason": r.get("reason") or r.get("skipReason") or "",
            "id": r.get("id"),
        }
        sid = r.get("id")
        if sid and sid in storms:
            s = [e for e in storms[sid]]
            start = next((e for e in s if e.get("phase") == "storm-start"), None)
            stop = next((e for e in s if e.get("phase") == "storm-stop"), None)
            if start:
                entry["stormStartAt"] = start.get("at")
                entry["stormShots"] = len([e for e in s if e.get("phase") == "storm-shot"])
            if stop:
                entry["stormStopReason"] = stop.get("reason") or ""
        out.append(entry)
    out.sort(key=lambda x: x.get("queuedAt") or 0, reverse=True)
    return out


def main():
    action = (sys.argv[1] if len(sys.argv) > 1 else "status").lower()
    if action == "start":
        sh("sudo -n systemctl enable grab-chrome; sudo -n systemctl start grab-chrome", 90)
        sh("sudo -n systemctl enable --now grab-watchdog.timer", 60)
        # 等 Chrome/CDP 起来后立刻补一次登录自愈：登录态约 24h 过期，
        # 过期的会话会让启动后停在 /admin/login，页面监控起不来（UI 一直「状态待确认」）。
        for _ in range(12):
            try:
                urllib.request.urlopen("http://127.0.0.1:9222/json/list", timeout=2).read()
                break
            except Exception:
                time.sleep(1)
        time.sleep(2)
        sh("python3 /home/ubuntu/grab/relogin.py", 60)
        time.sleep(2)
    elif action == "stop":
        sh("sudo -n systemctl disable --now grab-watchdog.timer", 60)
        sh("sudo -n systemctl stop grab-chrome; sudo -n systemctl disable grab-chrome", 90)
        time.sleep(2)

    snap = page_snapshot()
    diag = snap.get("diag") or {}
    build = {}
    try:
        import health
        build = health.build_state()
    except Exception:
        build = {"mismatch": []}
    tokens = snap.get("tokens") or {}
    queues = snap.get("queues") or {}
    payload = {
        "ok": True,
        "action": action,
        "serverTime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()),
        "serverEpochMs": int(time.time() * 1000),
        "status": {
            "chrome": active("grab-chrome"),
            "watchdog": active("grab-watchdog.timer"),
            "boot": sh("systemctl is-enabled grab-chrome", 10) or "unknown",
            "monitorAlive": bool(diag.get("alive")),
            "intervalMs": diag.get("ms"),
            "mode": diag.get("mode"),
            "fetches": diag.get("fetches"),
            "errors": diag.get("errs"),
            "lastError": diag.get("lastError") or "",
            "loggedIn": snap.get("loginOk"),
            "warmAgeMs": diag.get("warmAge"),
            "buildOk": not (build.get("mismatch") or []),
            "buildMismatch": build.get("mismatch") or [],
            "check": queues.get("check"),
            "review": queues.get("review"),
            "tokens": (tokens or {}).get("available"),
            "pool": snap.get("pool"),
            "guard": snap.get("guard"),
        },
        "tickets": build_tickets(snap.get("activity") or []),
    }
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
