"""Minimal CDP client over raw websocket (stdlib only, server has no ws lib)."""
import base64, json, os, socket, struct, urllib.parse, urllib.request


def http_json(path, port=9222):
    return json.load(urllib.request.urlopen("http://127.0.0.1:%d%s" % (port, path), timeout=10))


class WS:
    def __init__(self, url):
        u = urllib.parse.urlparse(url)
        host, port = u.hostname or "127.0.0.1", u.port or 80
        path = u.path or "/"
        self.sock = socket.create_connection((host, port), timeout=20)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((
            "GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % (path, host, port, key)
        ).encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise IOError("handshake closed")
            buf += chunk
        self.buf = buf.split(b"\r\n\r\n", 1)[1]

    def _parse(self):
        b = self.buf
        if len(b) < 2:
            return None, False
        b1 = b[0]
        masked = bool(b[1] & 0x80)
        ln = b[1] & 0x7F
        off = 2
        if ln == 126:
            if len(b) < 4:
                return None, False
            ln = struct.unpack(">H", b[2:4])[0]
            off = 4
        elif ln == 127:
            if len(b) < 10:
                return None, False
            ln = struct.unpack(">Q", b[2:10])[0]
            off = 10
        need = off + (4 if masked else 0) + ln
        if len(b) < need:
            return None, False
        payload = b[off + (4 if masked else 0):need]
        self.buf = b[need:]
        op = b1 & 0x0F
        if op == 8:
            return None, True
        if op == 9:  # ping -> pong
            self._send_raw(payload, 0x8A)
            return None, False
        try:
            return json.loads(payload.decode("utf-8", "replace")), False
        except ValueError:
            return None, False

    def _send_raw(self, payload, b0=0x81):
        mask = os.urandom(4)
        ln = len(payload)
        head = bytes([b0])
        if ln < 126:
            head += bytes([0x80 | ln])
        elif ln < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", ln)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", ln)
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

    def send(self, obj):
        self._send_raw(json.dumps(obj).encode())

    def next_frame(self, timeout=0.5):
        """Return next parsed message or None on timeout."""
        deadline = None
        while True:
            msg, closed = self._parse()
            if msg is not None:
                return msg
            if closed:
                raise IOError("socket closed by peer")
            self.sock.settimeout(timeout)
            try:
                chunk = self.sock.recv(65536)
            except socket.timeout:
                return None
            if not chunk:
                raise IOError("socket closed")
            self.buf += chunk

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


class CDP:
    def __init__(self, url):
        self.ws = WS(url)
        self.id = 0
        self.events = []

    def call(self, method, params=None, timeout=20):
        self.id += 1
        tid = self.id
        self.ws.send({"id": tid, "method": method, "params": params or {}})
        import time
        end = time.time() + timeout
        while time.time() < end:
            msg = self.ws.next_frame(timeout=1.0)
            if msg is None:
                continue
            if msg.get("id") == tid:
                return msg
            self.events.append(msg)
        raise IOError("timeout waiting for %s" % method)

    def pump(self, seconds, on_event=None):
        import time
        end = time.time() + seconds
        while time.time() < end:
            msg = self.ws.next_frame(timeout=min(0.5, max(0.01, end - time.time())))
            if msg is None:
                continue
            self.events.append(msg)
            if on_event:
                on_event(msg)

    def evaluate(self, expr, context_id=None):
        params = {"expression": expr, "returnByValue": True, "awaitPromise": True}
        if context_id is not None:
            params["contextId"] = context_id
        msg = self.call("Runtime.evaluate", params)
        res = msg.get("result", {})
        if "exceptionDetails" in res:
            return None
        return res.get("result", {}).get("value")

    def close(self):
        self.ws.close()


def page_tab(match):
    for t in http_json("/json/list"):
        if t.get("type") == "page" and match in t.get("url", ""):
            return t
    return None
