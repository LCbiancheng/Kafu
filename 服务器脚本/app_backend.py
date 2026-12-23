#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""macOS 客户端后端：一次调用返回「状态 + 每一单的延迟明细」。

用法:
  python3 app_backend.py            # JSON 状态
  python3 app_backend.py start      # 启动抢单后返回 JSON
  python3 app_backend.py stop       # 停止抢单后返回 JSON
"""
import json, re, subprocess, sys, time, datetime, collections, urllib.request, urllib.parse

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

# 允许从 App 一键交接的目标客服（与站点 /api/admin/staff 一致）。
AGENTS = {"54": "客服四季豆", "55": "客服小羊"}
# Bark 通知里用的短名。
AGENT_SHORT = {"54": "四季豆", "55": "小羊"}
# 交接成功的提示里显示的推送通道名称（绝不下发 key / webhook）。
CHANNEL_NAMES = {"bark": "Bark", "wecom": "企业微信", "pushplus": "PushPlus"}
# 目标客服推送配置（只在服务器上，chmod 600，不进代码库）：
#   {"54": {"channel": "bark", "key": "https://api.day.app/<key>"},
#    "55": {"channel": "wecom", "webhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>"}}
# 也支持 pushplus（{"channel":"pushplus","token":"...","pushplusChannel":"app"}）。
# 旧的 .bark_agents.json（{"54":"https://..."}）仍兼容读取。
NOTIFY_AGENTS_FILE = "/home/ubuntu/grab/.notify_agents.json"
BARK_AGENTS_FILE = "/home/ubuntu/grab/.bark_agents.json"


def sh(cmd, timeout=60):
    try:
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return p.stdout.strip()
    except Exception:
        return ""


def active(unit):
    return sh("systemctl is-active " + unit, 10) or "unknown"


def load_bark_agents():
    try:
        with open(BARK_AGENTS_FILE, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def bark_push(url, title, body, link=None):
    """发一条 Bark 推送；失败不影响交接本身。"""
    try:
        if not url.startswith("http"):
            url = "https://api.day.app/" + url
        full = url.rstrip("/") + "/" + urllib.parse.quote(title) + "/" + urllib.parse.quote(body)
        query = "group=" + urllib.parse.quote("指派")
        if link:
            query += "&url=" + urllib.parse.quote(link, safe="")
        with urllib.request.urlopen(full + "?" + query, timeout=15) as r:
            return 200 <= r.status < 300
    except Exception:
        return False


def pushplus_push(token, title, content, channel="app"):
    """PushPlus（推送加）推送；鸿蒙可用官方 App（已接华为系统推送）。"""
    try:
        payload = {"token": token, "title": title, "content": content,
                   "template": "txt", "channel": channel}
        req = urllib.request.Request(
            "https://www.pushplus.plus/send",
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        return data.get("code") == 200
    except Exception:
        return False


def wecom_bot_push(webhook, title, body, link=None):
    """企业微信群机器人（webhook）推送。群成员都能看到。"""
    try:
        payload = {"msgtype": "text", "text": {"content": title + "\n" + body}}
        req = urllib.request.Request(
            webhook,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        return data.get("errcode") == 0
    except Exception:
        return False


def load_agent_notify():
    try:
        with open(NOTIFY_AGENTS_FILE, encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and data:
            return data
    except Exception:
        pass
    # 兼容旧配置：值就是 Bark URL。
    try:
        with open(BARK_AGENTS_FILE, encoding="utf-8") as f:
            old = json.load(f)
        if isinstance(old, dict):
            return {str(k): {"channel": "bark", "key": str(v)}
                    for k, v in old.items() if isinstance(v, str)}
    except Exception:
        pass
    return {}


def normalize_notify_channel(cfg):
    """把通知配置归一成 (channel, cfg)；兼容旧配置里直接写 Bark URL 的字符串。"""
    if isinstance(cfg, str):
        cfg = {"channel": "bark", "key": cfg}
    if not isinstance(cfg, dict):
        return "", {}
    channel = str(cfg.get("channel") or "bark").lower()
    if channel in ("pushplus", "pp"):
        channel = "pushplus"
    elif channel in ("wecom", "wecom_bot", "wecombot"):
        channel = "wecom"
    return channel, cfg


def notify_channel_ready(channel, cfg):
    """只检查是否填了对应通道的必要字段，不把密钥发到前端。"""
    if channel == "bark":
        return bool(str(cfg.get("key") or cfg.get("url") or "").strip())
    if channel == "pushplus":
        return bool(str(cfg.get("token") or cfg.get("key") or "").strip())
    if channel == "wecom":
        return bool(str(cfg.get("webhook") or cfg.get("url") or cfg.get("key") or "").strip())
    return False


def list_assign_targets():
    """给 App 和手机控制页共用的交接目标列表；只含显示信息，不含任何推送密钥。"""
    configs = load_agent_notify()
    targets = []
    for admin_id, name in AGENTS.items():
        channel, cfg = normalize_notify_channel(configs.get(admin_id))
        targets.append({
            "id": int(admin_id),
            "name": name,
            "short": AGENT_SHORT.get(admin_id, name.replace("客服", "")),
            "channel": channel,
            "channelName": CHANNEL_NAMES.get(channel, channel),
            "configured": notify_channel_ready(channel, cfg),
        })
    return targets


def notify_agent(to_admin, title, body, link=None):
    channel, cfg = normalize_notify_channel(load_agent_notify().get(str(to_admin)))
    if not channel:
        return False
    if channel == "bark":
        return bark_push(str(cfg.get("key") or cfg.get("url") or ""), title, body, link)
    if channel == "pushplus":
        return pushplus_push(str(cfg.get("token") or cfg.get("key") or ""), title, body,
                             str(cfg.get("pushplusChannel") or "app"))
    if channel == "wecom":
        return wecom_bot_push(str(cfg.get("webhook") or cfg.get("url") or cfg.get("key") or ""),
                              title, body, link)
    return False


HANDOVER_JS = """(async()=>{try{
const mr=await fetch('/api/admin/me',{credentials:'same-origin',cache:'no-store'});
if(mr.status===401||(mr.redirected&&new URL(mr.url).pathname==='/admin/login'))return JSON.stringify({ok:false,stage:'login',status:mr.status,ticketNo:null,targetId:__TARGET__,targetName:'__NAME__',message:'登录态已丢失，请先重新登录'});
const me=await mr.json();
const gr=await fetch('/api/admin/tickets/__TICKET__',{credentials:'same-origin',cache:'no-store'});
if(gr.status!==200)return JSON.stringify({ok:false,stage:'read',status:gr.status,ticketNo:null,targetId:__TARGET__,targetName:'__NAME__',message:gr.status===401?'登录态已丢失':'读取工单失败'});
const t=await gr.json();
const targetId=__TARGET__;
const targetName='__NAME__';
if(t.assignedAdminId!==me.id)return JSON.stringify({ok:false,stage:'owner',status:200,ticketNo:t.ticketNo,targetId:targetId,targetName:targetName,message:'该单当前已不属于你（'+(t.assignedAdmin||'无人')+'）'});
if(!['WAITING_ORDER','NEED_MORE','MANUAL_REVIEW','APPROVED','PROCESSING'].includes(t.status))return JSON.stringify({ok:false,stage:'status',status:200,ticketNo:t.ticketNo,targetId:targetId,targetName:targetName,message:'当前状态不能交接：'+(t.status||'')});
const r=await fetch('/api/admin/tickets/__TICKET__/handover',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({toAdminId:targetId})});
const txt=await r.text();let b=null;try{b=JSON.parse(txt)}catch(e){}
return JSON.stringify({ok:r.ok,stage:'handover',status:r.status,ticketNo:t.ticketNo,targetId:targetId,targetName:targetName,message:r.ok?'已交接':((b&&(b.error||b.message))||txt.slice(0,200))});
}catch(e){return JSON.stringify({ok:false,stage:'exception',status:0,ticketNo:null,targetId:__TARGET__,targetName:'__NAME__',message:String(e)})}})()"""


def do_handover(ticket_id, to_admin):
    """用站点自己的 handover 接口把工单交接给目标客服，成功后推 Bark 到对方手机。"""
    name = AGENTS.get(str(to_admin), "")
    if not name:
        return {"ok": False, "message": "不支持的目标客服", "targetId": int(to_admin), "targetName": ""}
    expr = (HANDOVER_JS.replace("__TICKET__", str(ticket_id))
            .replace("__TARGET__", str(to_admin)).replace("__NAME__", name))
    try:
        out = subprocess.run([sys.executable, GRAB + "/srv_eval.py", expr, "--only", "main"],
                             capture_output=True, text=True, timeout=60).stdout
    except Exception as e:
        return {"ok": False, "message": "执行超时或失败：" + str(e), "targetId": int(to_admin), "targetName": name}
    result = None
    for line in out.splitlines():
        if "] " not in line:
            continue
        try:
            val = json.loads(line.split("] ", 1)[1])
            if isinstance(val, str):
                val = json.loads(val)
            if isinstance(val, dict):
                result = val
                break
        except Exception:
            pass
    if result is None:
        return {"ok": False, "message": "没有拿到交接结果（监控页可能不可用）",
                "targetId": int(to_admin), "targetName": name}
    result.setdefault("targetId", int(to_admin))
    result.setdefault("targetName", name)
    if not result.get("ok"):
        return result
    short = AGENT_SHORT.get(str(to_admin), name.replace("客服", ""))
    title = "开始工作了%sヾ(◍°∇°◍)ﾉﾞ" % short
    body = "工单%s需要你处理哦" % (result.get("ticketNo") or str(ticket_id))
    link = "https://kefu.ttzzaaww.shop/admin/tickets/%s" % ticket_id
    pushed = notify_agent(to_admin, title, body, link)
    channel, _ = normalize_notify_channel(load_agent_notify().get(str(to_admin)))
    result["pushed"] = pushed
    result["channel"] = channel
    result["channelName"] = CHANNEL_NAMES.get(channel, channel)
    result["message"] = "已交接"
    return result


LIST_MY_JS = """(async()=>{try{
const mr=await fetch('/api/admin/me',{credentials:'same-origin',cache:'no-store'});
if(mr.status===401||(mr.redirected&&new URL(mr.url).pathname==='/admin/login'))return JSON.stringify({ok:false,message:'登录态已丢失'});
const me=await mr.json();
const r=await fetch('/api/admin/tickets?page=1&pageSize=100',{credentials:'same-origin',cache:'no-store'});
if(r.status!==200)return JSON.stringify({ok:false,message:r.status===401?'登录态已丢失':'读取工单失败'});
const j=await r.json();
const active=['WAITING_ORDER','NEED_MORE','MANUAL_REVIEW','APPROVED','PROCESSING'];
const items=(j.items||[]).filter(x=>x.assignedAdmin===me.displayName&&active.includes(x.status))
  .map(x=>({id:x.id,no:x.ticketNo,status:x.status,queueNo:x.queueNo||'',updatedAt:x.updatedAt||''}));
items.sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
return JSON.stringify({ok:true,me:me.id,displayName:me.displayName,total:j.total,items});
}catch(e){return JSON.stringify({ok:false,message:String(e)})}})()"""


def list_my_tickets():
    """列出当前负责人是我、且仍可交接的工单（给手机控制页用）。只在请求时查询。"""
    try:
        out = subprocess.run([sys.executable, GRAB + "/srv_eval.py", LIST_MY_JS, "--only", "main"],
                             capture_output=True, text=True, timeout=60).stdout
    except Exception as e:
        return {"ok": False, "message": "查询超时或失败：" + str(e)}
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
    return {"ok": False, "message": "没有拿到工单列表（监控页可能不可用）"}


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
        phase = e.get("phase")
        # 抢到单的确认信号有三条路径：接口连发命中（claim-next-ok）、
        # MAIN 直发 /claim 成功（direct-claim-ok）、网站明确返回成功（confirmed）。
        # 之前只认 claim-next-ok，导致纯直发抢到的单在 App 里显示成「观察中」。
        if phase in ("claim-next-ok", "direct-claim-ok", "confirmed"):
            at = e.get("at")
            if at is not None and ("winAt" not in rec or at < rec["winAt"]):
                rec["winAt"] = at
                rec["reason"] = e.get("reason") or rec.get("reason") or ""
            if phase == "claim-next-ok":
                m = re.search(r"第 (\d+) 发，(\d+)ms", text)
                if m:
                    rec["shot"] = int(m.group(1))
                    rec["sinceMs"] = int(m.group(2))
            m = re.search(r"id=(\d+)", text)
            if m:
                rec["id"] = m.group(1)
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
    handover_result = None
    if action == "handover":
        if len(sys.argv) >= 4 and re.fullmatch(r"\d+", sys.argv[2]) and sys.argv[3] in AGENTS:
            handover_result = do_handover(sys.argv[2], sys.argv[3])
        else:
            handover_result = {"ok": False, "message": "交接参数不正确"}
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
        "handover": handover_result,
        "assignTargets": list_assign_targets(),
    }
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
