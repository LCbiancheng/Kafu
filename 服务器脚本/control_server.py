#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""M4 手机开关：带 token 的本机控制服务，由 Caddy 在前面做 HTTPS。

路由（token 是 /home/ubuntu/grab/.control_token 里的一串随机字符）:
  GET       /<token>/          手机控制页
  GET/POST  /<token>/start     启动抢单（同 M4 客户端「启动」）
  GET/POST  /<token>/stop      停止抢单（同 M4 客户端「停止」）
  GET       /<token>/status    {"ok":true,"chrome":"active","watchdog":"active"}
  GET       /<token>/targets   交接目标及通知通道（只含显示信息，不含密钥）
  GET       /<token>/tickets   我的、仍可交接的工单（只在你打开/刷新页面时查）
  GET/POST  /<token>/assign/<工单ID>/<目标客服ID>  交接（54 四季豆 / 55 小羊）

其他路径一律 404。只监听 127.0.0.1:8787，外网由 Caddy 反向代理并终止 TLS。
token 只存在服务器上，不进代码库。
"""
import json
import re
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

TOKEN_FILE = "/home/ubuntu/grab/.control_token"
BACKEND = "/home/ubuntu/grab/app_backend.py"
WORKDIR = "/home/ubuntu/grab"
PORT = 8787

sys.path.insert(0, WORKDIR)
import app_backend as backend  # noqa: E402

try:
    with open(TOKEN_FILE, encoding="utf-8") as f:
        TOKEN = f.read().strip()
except Exception:
    TOKEN = ""

LOCK = threading.Lock()
HANDOVER_LOCK = threading.Lock()

PAGE = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>M4 抢单控制</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 0%,#1b2436,#0b0f17 70%);color:#e8eefc;font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
.card{width:min(88vw,380px);background:rgba(22,28,41,.92);border:1px solid rgba(255,255,255,.08);border-radius:26px;padding:28px 24px;box-shadow:0 20px 60px rgba(0,0,0,.45)}
h1{margin:0 0 4px;font-size:23px;letter-spacing:.3px}
.sub{color:#8b97ad;font-size:13px;margin-bottom:18px}
.state{display:flex;align-items:center;gap:10px;padding:14px 16px;border-radius:16px;background:rgba(255,255,255,.04);margin-bottom:18px;font-size:17px;font-weight:600}
.dot{width:11px;height:11px;border-radius:50%;background:#7a8698;box-shadow:0 0 0 4px rgba(122,134,152,.15)}
.dot.on{background:#34d399;box-shadow:0 0 0 4px rgba(52,211,153,.16)}
.dot.off{background:#f87171;box-shadow:0 0 0 4px rgba(248,113,113,.16)}
button.big{width:100%;height:56px;border:0;border-radius:16px;font-size:18px;font-weight:700;margin-top:12px;cursor:pointer}
button.big:disabled{opacity:.45;cursor:default}
button.mini{height:32px;padding:0 10px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#e8eefc;font-size:12px;font-weight:600;cursor:pointer}
button.mini:disabled{opacity:.45}
.start{background:linear-gradient(135deg,#2f7df6,#1f5fd0);color:#fff}
.stop{background:rgba(248,113,113,.14);color:#ff8b8b;border:1px solid rgba(248,113,113,.25)}
.msg{margin-top:14px;font-size:13px;color:#95a3b8;word-break:break-word;white-space:pre-wrap}
.section{margin-top:20px;border-top:1px solid rgba(255,255,255,.08);padding-top:16px}
.section h2{font-size:14px;color:#9fb0c7;font-weight:600;margin:0 0 10px;display:flex;justify-content:space-between;align-items:center}
.ticket{padding:12px 0;border-bottom:1px solid rgba(255,255,255,.05)}
.ticket:last-child{border-bottom:0}
.tno{font-family:ui-monospace,Menlo,monospace;font-size:13px}
.st{font-size:11px;color:#8b97ad;margin-top:2px}
.acts{display:flex;gap:6px;margin-top:9px}
.acts button{flex:1;height:36px;font-size:13px}
</style>
</head>
<body>
<div class="card">
  <h1>M4 抢单</h1>
  <div class="sub">手机控制 · 启动 / 停止 / 指派</div>
  <div class="state"><span id="dot" class="dot"></span><span id="label">读取中…</span></div>
  <button id="start" class="start big" disabled onclick="act('start')">启动抢单</button>
  <button id="stop" class="stop big" disabled onclick="act('stop')">停止抢单</button>
  <div id="msg" class="msg"></div>
  <div class="section">
    <h2>我的待处理工单 <button class="mini" onclick="reloadAll()">刷新</button></h2>
    <div id="tickets" class="msg">加载中…</div>
  </div>
</div>
<script>
const base = location.pathname.replace(/\/+$/, '');
const $ = id => document.getElementById(id);
let busy = false;
function render(s) {
  const running = s.chrome === 'active';
  $('dot').className = 'dot ' + (s.chrome === 'active' ? 'on' : 'off');
  $('label').textContent = running ? '运行中' : '已停止';
  $('start').disabled = busy || running;
  $('stop').disabled = busy || !running;
}
async function refresh() {
  try {
    const r = await fetch(base + '/status', { cache: 'no-store' });
    render(await r.json());
  } catch (e) { $('label').textContent = '状态读取失败'; }
}
async function act(a) {
  if (busy) return;
  if (!confirm(a === 'start' ? '确定要启动抢单吗？' : '确定要停止抢单吗？')) return;
  busy = true; $('start').disabled = $('stop').disabled = true;
  $('msg').textContent = a === 'start' ? '正在启动，可能要十几秒…' : '正在停止…';
  try {
    const r = await fetch(base + '/' + a, { method: 'POST' });
    const j = await r.json();
    $('msg').textContent = j.message || JSON.stringify(j);
  } catch (e) { $('msg').textContent = '请求失败：' + e; }
  busy = false;
  await refresh();
}
const ACTIVE_LABEL = {WAITING_ORDER:'等待订单',NEED_MORE:'待补充',MANUAL_REVIEW:'需核对',APPROVED:'已核验',PROCESSING:'处理中'};
let ticketMap = {};
let assignTargets = [
  {id:54,name:'客服四季豆',short:'四季豆',channelName:'Bark',configured:true},
  {id:55,name:'客服小羊',short:'小羊',channelName:'企业微信',configured:true}
];
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function targetFor(id) { return assignTargets.find(t => Number(t.id) === Number(id)); }
function targetLabel(t) {
  const short = t.short || String(t.name || '').replace(/^客服/, '') || ('#' + t.id);
  const via = t.channelName ? ' · ' + t.channelName : '';
  const off = t.configured === false ? '（未配置通知）' : '';
  return '给' + short + via + off;
}
async function loadTargets() {
  try {
    const r = await fetch(base + '/targets', { cache: 'no-store' });
    const j = await r.json();
    if (j.ok && Array.isArray(j.targets) && j.targets.length) assignTargets = j.targets;
  } catch (e) { /* 保留内置目标，不影响交接 */ }
}
async function loadTickets() {
  const box = $('tickets');
  box.textContent = '加载中…';
  try {
    const r = await fetch(base + '/tickets', { cache: 'no-store' });
    const j = await r.json();
    if (!j.ok) { box.textContent = j.message || '读取失败'; return; }
    ticketMap = {};
    const items = j.items || [];
    items.forEach(t => { ticketMap[t.id] = t; });
    if (!items.length) { box.textContent = '暂无我的待处理工单'; return; }
    box.innerHTML = items.map(t =>
      '<div class="ticket"><div><div class="tno">' + esc(t.no) + '</div><div class="st">' +
      esc(ACTIVE_LABEL[t.status] || t.status) + '</div></div><div class="acts">' +
      assignTargets.map(target =>
        '<button class="mini" onclick="assign(' + Number(t.id) + ',' + Number(target.id) + ')">' +
        esc(targetLabel(target)) + '</button>').join('') +
      '</div></div>').join('');
  } catch (e) { box.textContent = '读取失败：' + e; }
}
async function reloadAll() {
  await loadTargets();
  await loadTickets();
}
async function assign(id, aid) {
  const t = ticketMap[id];
  const no = t ? t.no : ('#' + id);
  const target = targetFor(aid);
  const name = target ? target.name : ('客服' + aid);
  if (!confirm('把 ' + no + ' 交给 ' + name + '？')) return;
  $('msg').textContent = '正在交接…';
  try {
    const r = await fetch(base + '/assign/' + id + '/' + aid, { method: 'POST' });
    const j = await r.json();
    const text = j.message || (j.ok ? '已交接' : '交接失败');
    $('msg').textContent = text;
    alert(text);
  } catch (e) { $('msg').textContent = '请求失败：' + e; }
  await reloadAll();
}
refresh(); setInterval(refresh, 5000);
reloadAll();
document.addEventListener('visibilitychange', () => { if (!document.hidden) reloadAll(); });
</script>
</body>
</html>
"""


def unit_active(unit):
    try:
        p = subprocess.run(["systemctl", "is-active", unit], capture_output=True, text=True, timeout=10)
        return p.stdout.strip() or "unknown"
    except Exception:
        return "unknown"


class Handler(BaseHTTPRequestHandler):
    server_version = "M4Control"
    sys_version = ""

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.end_headers()
        try:
            self.wfile.write(data)
        except Exception:
            pass

    def _route(self):
        path = urlparse(self.path).path
        prefix = "/" + TOKEN
        if not TOKEN or not (path == prefix or path.startswith(prefix + "/")):
            return None
        return path[len(prefix):].strip("/")

    def _status(self):
        self._send(200, json.dumps({
            "ok": True,
            "chrome": unit_active("grab-chrome"),
            "watchdog": unit_active("grab-watchdog.timer"),
        }, ensure_ascii=False))

    def _action(self, action):
        if not LOCK.acquire(blocking=False):
            return self._send(409, json.dumps({"ok": False, "message": "上一个操作还在执行，请稍等"}, ensure_ascii=False))
        try:
            p = subprocess.run([sys.executable, BACKEND, action], cwd=WORKDIR,
                               capture_output=True, text=True, timeout=150)
            data = None
            for line in reversed((p.stdout or "").strip().splitlines()):
                line = line.strip()
                if line.startswith("{"):
                    try:
                        data = json.loads(line)
                        break
                    except Exception:
                        pass
            if isinstance(data, dict) and data.get("ok"):
                s = data.get("status") or {}
                if action == "start":
                    msg = "已启动，监控在线" if s.get("monitorAlive") is True else "已启动"
                else:
                    msg = "已停止"
                return self._send(200, json.dumps({
                    "ok": True, "message": msg, "chrome": s.get("chrome"),
                    "monitorAlive": s.get("monitorAlive"), "loggedIn": s.get("loggedIn"),
                }, ensure_ascii=False))
            detail = ((p.stdout or "").strip().splitlines()[-1] if (p.stdout or "").strip() else (p.stderr or "").strip())[:300]
            return self._send(500, json.dumps({"ok": False, "message": "操作失败：" + detail}, ensure_ascii=False))
        except subprocess.TimeoutExpired:
            return self._send(504, json.dumps({"ok": False, "message": "执行超时"}, ensure_ascii=False))
        except Exception as e:
            return self._send(500, json.dumps({"ok": False, "message": str(e)}, ensure_ascii=False))
        finally:
            LOCK.release()

    def _tickets(self):
        try:
            data = backend.list_my_tickets()
        except Exception as e:
            data = {"ok": False, "message": str(e)}
        return self._send(200 if data.get("ok") else 500, json.dumps(data, ensure_ascii=False))

    def _targets(self):
        try:
            data = {"ok": True, "targets": backend.list_assign_targets()}
        except Exception as e:
            data = {"ok": False, "message": str(e)}
        return self._send(200 if data.get("ok") else 500, json.dumps(data, ensure_ascii=False))

    def _assign(self, route):
        parts = route.split("/")
        if len(parts) != 3 or not re.fullmatch(r"\d+", parts[1]) or parts[2] not in ("54", "55"):
            return self._send(400, json.dumps({"ok": False, "message": "参数不正确"}, ensure_ascii=False))
        if not HANDOVER_LOCK.acquire(blocking=False):
            return self._send(409, json.dumps({"ok": False, "message": "上一个交接还在处理，请稍等"}, ensure_ascii=False))
        try:
            res = backend.do_handover(parts[1], parts[2])
            ok = bool(res.get("ok"))
            if ok:
                pushed = res.get("pushed") is True
                channel = str(res.get("channelName") or "")
                if pushed and channel:
                    suffix = "，已发 %s 通知" % channel
                elif pushed:
                    suffix = "，已通知对方"
                elif channel:
                    suffix = "，但 %s 通知未发出" % channel
                else:
                    suffix = "，但对方通知未配置"
                msg = "已把 %s 交给 %s%s" % (
                    res.get("ticketNo") or parts[1], res.get("targetName") or "", suffix)
            else:
                msg = "交接失败：" + str(res.get("message") or "未知错误")
            res["ok"] = ok
            res["message"] = msg
            return self._send(200 if ok else 400, json.dumps(res, ensure_ascii=False))
        except Exception as e:
            return self._send(500, json.dumps({"ok": False, "message": str(e)}, ensure_ascii=False))
        finally:
            HANDOVER_LOCK.release()

    def do_GET(self):
        route = self._route()
        if route is None:
            return self._send(404, json.dumps({"ok": False, "message": "not found"}))
        if route == "":
            return self._send(200, PAGE, "text/html; charset=utf-8")
        if route == "status":
            return self._status()
        if route in ("start", "stop"):
            return self._action(route)
        if route == "tickets":
            return self._tickets()
        if route == "targets":
            return self._targets()
        if route.startswith("assign/"):
            return self._assign(route)
        return self._send(404, json.dumps({"ok": False, "message": "not found"}))

    def do_POST(self):
        route = self._route()
        if route in ("start", "stop"):
            return self._action(route)
        if route.startswith("assign/"):
            return self._assign(route)
        return self._send(404, json.dumps({"ok": False, "message": "not found"}))


def main():
    if not TOKEN:
        print("control_server: 缺少 .control_token，拒绝启动", flush=True)
        return 1
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    print("control_server listening on 127.0.0.1:%d" % PORT, flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
