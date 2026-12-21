import json, urllib.request, socket, os, struct, base64, time
QUEUE="https://kefu.ttzzaaww.shop/admin/queue?tab=check"
def tabs():
    try: return json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list", timeout=10))
    except: return []
def connect(u):
    host, port = "127.0.0.1", int(u.split(":")[2].split("/")[0]); path = "/" + u.split("/",3)[3]
    s = socket.create_connection((host, port), timeout=20)
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall(("GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"%(path,host,port,key)).encode())
    r = s.recv(4096)
    while b"\r\n\r\n" not in r: r += s.recv(4096)
    return s
def send(s,o):
    d=json.dumps(o).encode(); m=os.urandom(4); ln=len(d); h=bytes([0x81])
    if ln<126: h+=bytes([0x80|ln])
    elif ln<65536: h+=bytes([0x80|126])+struct.pack(">H",ln)
    else: h+=bytes([0x80|127])+struct.pack(">Q",ln)
    s.sendall(h+m+bytes(b^m[i%4] for i,b in enumerate(d)))
def recv(s,tid):
    while True:
        b1=s.recv(2)
        if len(b1)<2: return None
        ln=b1[1]&0x7F
        if ln==126: ln=struct.unpack(">H",s.recv(2))[0]
        elif ln==127: ln=struct.unpack(">Q",s.recv(8))[0]
        buf=b""
        while len(buf)<ln: buf+=s.recv(ln-len(buf))
        m=json.loads(buf)
        if m.get("id")==tid: return m

pages=[t for t in tabs() if t.get("type")=="page"]
if not pages:
    print("无页面"); raise SystemExit(1)

target=None
for p in pages:
    if "tab=check" in p.get("url",""): target=p; break
if target is None:
    target=pages[0]
    s=connect(target["webSocketDebuggerUrl"])
    send(s,{"id":1,"method":"Page.navigate","params":{"url":QUEUE}})
    recv(s,1); s.close()
    print("已导航到队列页")

try:
    s=connect(target["webSocketDebuggerUrl"])
    send(s,{"id":2,"method":"Page.bringToFront","params":{}})
    recv(s,2); s.close()
    print("已置前")
except Exception as e:
    print("置前失败:", e)

import http.client
for p in pages:
    if p.get("url","")=="about:blank" and p.get("id"):
        try:
            c=http.client.HTTPConnection("127.0.0.1",9222,timeout=5)
            c.request("GET","/json/close/"+p["id"]); c.getresponse().read(); c.close()
            print("已关闭空白标签")
        except: pass
