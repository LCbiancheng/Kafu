#!/usr/bin/env python3
# 登录态自愈：页面落到 /admin/login 或队列接口 401 时，自动用 .login 里的凭据重登再导航回队列页。
# 凭据从 /home/ubuntu/grab/.login（两行：用户名、密码，chmod 600）读取，不写进代码。
import sys, time, os
sys.path.insert(0, "/home/ubuntu/grab")
from cdp import CDP, page_tab

LOGIN_FILE = "/home/ubuntu/grab/.login"
LOGIN_URL = "https://kefu.ttzzaaww.shop/admin/login"

FILL_JS = (
    "(()=>{"
    "const setNative=(el,v)=>{const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;"
    "s.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};"
    "const ins=document.querySelectorAll('input');"
    "if(ins.length>=2){setNative(ins[0],%r);setNative(ins[1],%r);return 'filled';}"
    "return 'no inputs';})()"
)
SUBMIT_JS = ("(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='登录');"
             "if(b){b.click();return 'clicked';}return 'no button';})()")
API_JS = ("(async()=>{try{const r=await fetch('/api/admin/queue?tab=check',{credentials:'same-origin',cache:'no-store',"
          "headers:{Accept:'application/json'}});"
          "if(r.status===401||(r.redirected&&new URL(r.url).pathname==='/admin/login'))return 'login';"
          "return 'ok';}catch(e){return 'err';}})()")


def creds():
    with open(LOGIN_FILE, encoding="utf-8") as f:
        lines = [ln.strip() for ln in f if ln.strip()]
    return (lines[0], lines[1]) if len(lines) >= 2 else (None, None)


def main_ctx(c):
    """返回页面主世界的 context id（清掉历史事件，取最新的那个）。"""
    c.events = []
    c.call("Runtime.enable")
    c.pump(0.4)
    found = None
    for m in c.events:
        if m.get("method") == "Runtime.executionContextCreated":
            ctx = m["params"]["context"]
            if (ctx.get("auxData") or {}).get("isDefault"):
                found = ctx["id"]
    return found


def do_login(c, user, pwd):
    c.call("Page.navigate", {"url": LOGIN_URL})
    time.sleep(4)
    cid = main_ctx(c)
    print("relogin 填表:", c.evaluate(FILL_JS % (user, pwd), cid))
    time.sleep(0.6)
    print("relogin 提交:", c.evaluate(SUBMIT_JS, cid))
    time.sleep(6)


def main():
    user, pwd = creds()
    if not user or not pwd:
        print("relogin: 缺凭据")
        return 1
    t = page_tab("tab=check") or page_tab("admin/login")
    if not t:
        print("relogin: 没有页面")
        return 1
    c = CDP(t["webSocketDebuggerUrl"])
    try:
        c.call("Page.enable")
        cid = main_ctx(c)
        on_login = "admin/login" in t.get("url", "")
        status = c.evaluate(API_JS, cid) if cid is not None else "err"
        if not on_login and status == "ok":
            print("relogin: 已登录（API ok），跳过")
            return 0
        print("relogin: on_login=%s api=%s，开始重新登录" % (on_login, status))
        do_login(c, user, pwd)
    finally:
        c.close()
    os.system("python3 /home/ubuntu/grab/navigate.py >/dev/null 2>&1")
    print("relogin: 已重新登录并导航回队列")
    return 0


if __name__ == "__main__":
    sys.exit(main())
