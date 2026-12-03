#!/usr/bin/env python3
"""Real Nginx transport regression using disposable HTTP upstreams; no production secrets."""
import base64
import hashlib
import http.client
import http.server
import json
import pathlib
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest

CONFIG = pathlib.Path(__file__).resolve().with_name("ocean-staging.conf")
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *_):
        pass
    def do_GET(self):
        if self.path == "/api/runs/test/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", "18")
            self.end_headers()
            self.wfile.write(b"data: a\n\n")
            self.wfile.flush()
            time.sleep(2)
            self.wfile.write(b"data: b\n\n")
            self.wfile.flush()
            self.close_connection = True
            return
        if self.path.startswith("/socket.io/") and self.headers.get("Upgrade", "").lower() == "websocket":
            key = self.headers["Sec-WebSocket-Key"]
            accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            self.send_response(101)
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.end_headers()
            self.wfile.flush()
            self.wfile.write(b"\x81\x02ok")
            self.wfile.flush()
            self.close_connection = True
            return
        body = json.dumps({"port": self.server.server_port, "path": self.path,
                           "headers": dict(self.headers)}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

class Transport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        nginx = shutil.which("nginx") or "/usr/sbin/nginx"
        cls.tmp = tempfile.TemporaryDirectory(prefix="ocean-ingress-")
        cls.addClassCleanup(cls.tmp.cleanup)
        root = pathlib.Path(cls.tmp.name)
        for name in ("client_body", "proxy", "fastcgi", "uwsgi", "scgi"):
            (root / name).mkdir()
        conf = root / "nginx.conf"
        conf.write_text(f"""worker_processes 1;
pid {root}/nginx.pid;
error_log stderr notice;
events {{ worker_connections 64; }}
http {{
    client_body_temp_path {root}/client_body;
    proxy_temp_path {root}/proxy;
    fastcgi_temp_path {root}/fastcgi;
    uwsgi_temp_path {root}/uwsgi;
    scgi_temp_path {root}/scgi;
    include {CONFIG};
}}
""")
        args = [nginx, "-p", str(root) + "/", "-c", str(conf)]
        subprocess.run(args + ["-t"], check=True)
        for port in (3000, 8081):
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
            server.daemon_threads = True
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
        proc = subprocess.Popen(args + ["-g", "daemon off;"])
        def stop():
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        cls.addClassCleanup(stop)
        for _ in range(50):
            if proc.poll() is not None:
                raise RuntimeError("Nginx stopped before readiness")
            try:
                with socket.create_connection(("127.0.0.1", 18080), timeout=.1):
                    return
            except OSError:
                time.sleep(.1)
        raise RuntimeError("Nginx did not bind staging port")

    def request(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", 18080, timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", path, headers=headers or {})
        response = conn.getresponse()
        return response.status, response.read()

    def test_web_and_gateway_routes(self):
        for path, port in (("/", 8081), ("/app/test?q=1", 8081), ("/api/runs?id=1", 3000), ("/socket.io/?EIO=4&transport=polling", 3000)):
            with self.subTest(path=path):
                code, body = self.request(path)
                self.assertEqual(code, 200)
                data = json.loads(body)
                self.assertEqual((data["port"], data["path"]), (port, path))

    def test_spoofed_forwarding_and_sso_removed(self):
        code, body = self.request("/api/runs", {
            "X-Forwarded-For": "8.8.8.8", "X-Real-IP": "8.8.8.8",
            "X-Forwarded-Proto": "https", "X-Forwarded-Host": "evil.invalid",
            "Forwarded": "for=8.8.8.8", "X-SSO-Token": "forged",
            "X-User-ID": "admin", "X-User-Name": "admin",
            "Authorization": "Bearer test", "Cookie": "ocean_session=test",
        })
        self.assertEqual(code, 200)
        h = {k.lower(): v for k, v in json.loads(body)["headers"].items()}
        self.assertEqual(h["x-forwarded-for"], "127.0.0.1")
        self.assertEqual(h["x-real-ip"], "127.0.0.1")
        self.assertEqual(h["x-forwarded-proto"], "http")
        self.assertEqual(h["x-forwarded-host"], "127.0.0.1:18080")
        self.assertEqual(h["authorization"], "Bearer test")
        self.assertEqual(h["cookie"], "ocean_session=test")
        for name in ("forwarded", "x-sso-token", "x-user-id", "x-user-name"):
            self.assertNotIn(name, h)

    def test_blocked_routes_and_host(self):
        for path in ("/api/metrics", "/API/METRICS/", "/api/%6detrics", "/api/mcp-servers/sync", "/api/mcp/resources/read", "/api/mcp/config/reload", "/proxy/file", "/api/chat/autocomplete", "/public/uploads/test", "/PUBLIC/uploads/test"):
            with self.subTest(path=path):
                self.assertEqual(self.request(path)[0], 404)
        self.assertEqual(self.request("/", {"Host": "evil.invalid"})[0], 421)

    def test_sse_first_event_before_second(self):
        conn = http.client.HTTPConnection("127.0.0.1", 18080, timeout=1.5)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/runs/test/events")
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.read(9), b"data: a\n\n")
        conn.sock.settimeout(5)
        self.assertEqual(response.read(9), b"data: b\n\n")

    def test_websocket_upgrade_and_frame(self):
        with socket.create_connection(("127.0.0.1", 18080), timeout=5) as s:
            s.sendall(b"GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\nHost: localhost:18080\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n")
            with s.makefile("rb") as f:
                status = f.readline()
                self.assertIn(b"101", status)
                headers = {}
                while True:
                    line = f.readline()
                    if line == b"\r\n": break
                    self.assertTrue(line)
                    k, v = line.decode().split(":", 1)
                    headers[k.lower()] = v.strip()
                self.assertEqual(headers["sec-websocket-accept"], "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
                self.assertEqual(f.read(4), b"\x81\x02ok")

if __name__ == "__main__":
    unittest.main(verbosity=2)
