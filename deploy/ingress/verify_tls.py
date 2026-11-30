#!/usr/bin/env python3
"""Disposable real Nginx HTTPS + ACME challenge transport and rollback tests."""
import http.client
import http.server
import pathlib
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest

from ingress_tls import apply_config, domain_name, render_challenge, render_tls
from check_certificate import inspect_certificate
from verify_transport import Handler

DOMAIN = "ocean.example"


class TLS(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="ocean-tls-")
        cls.addClassCleanup(cls.tmp.cleanup)
        root = pathlib.Path(cls.tmp.name)
        cls.root = root
        lineage = root / DOMAIN
        lineage.mkdir()
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-days", "30", "-subj", f"/CN={DOMAIN}",
                        "-addext", f"subjectAltName=DNS:{DOMAIN}",
                        "-keyout", str(lineage / "privkey.pem"),
                        "-out", str(lineage / "fullchain.pem")],
                       check=True, capture_output=True)
        cls.context = ssl.create_default_context(cafile=str(lineage / "fullchain.pem"))
        webroot = root / "acme"
        challenge = webroot / ".well-known" / "acme-challenge"
        challenge.mkdir(parents=True)
        (challenge / "test-token").write_text("challenge-ok")
        (webroot / "private-file").write_text("must-not-serve")
        for name in ("client_body", "proxy", "fastcgi", "uwsgi", "scgi"):
            (root / name).mkdir()
        (root / "tls.conf").write_text(render_tls(DOMAIN, cert_root=root))
        (root / "challenge.conf").write_text(render_challenge(DOMAIN, root=webroot))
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
    include {root}/tls.conf;
    include {root}/challenge.conf;
}}
""")
        for port in (3000, 8081):
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
            server.daemon_threads = True
            threading.Thread(target=server.serve_forever, daemon=True).start()
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
        args = [shutil.which("nginx") or "/usr/sbin/nginx", "-p", str(root) + "/", "-c", str(conf)]
        subprocess.run(args + ["-t"], check=True)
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
                raise RuntimeError("Nginx exited")
            try:
                with socket.create_connection(("127.0.0.1", 18443), timeout=.1):
                    return
            except OSError:
                time.sleep(.1)
        raise RuntimeError("TLS listener not ready")

    def request(self, path, host=DOMAIN):
        with socket.create_connection(("127.0.0.1", 18443), timeout=5) as raw:
            with self.context.wrap_socket(raw, server_hostname=DOMAIN) as tls:
                tls.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
                response = http.client.HTTPResponse(tls)
                response.begin()
                return response.status, response.read()

    def test_tls_routes_host_and_forwarding(self):
        for path, port in (("/", 8081), ("/api/runs", 3000), ("/socket.io/?EIO=4&transport=polling", 3000)):
            import json
            code, body = self.request(path)
            self.assertEqual(code, 200)
            data = json.loads(body)
            self.assertEqual(data["port"], port)
            self.assertEqual(data["headers"]["X-Forwarded-Proto"], "https")
        self.assertEqual(self.request("/", host="evil.example")[0], 421)
        self.assertEqual(self.request("/api/metrics")[0], 404)

    def test_certificate_health_and_mismatch(self):
        days, digest = inspect_certificate(DOMAIN, cert_root=self.root, context=self.context)
        self.assertGreater(days, 14)
        self.assertEqual(len(digest), 64)
        with self.assertRaisesRegex(ValueError, "expires"):
            inspect_certificate(DOMAIN, cert_root=self.root, context=self.context, minimum_days=31)
        with tempfile.TemporaryDirectory() as other:
            lineage = pathlib.Path(other) / DOMAIN
            lineage.mkdir()
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-days", "30", "-subj", f"/CN={DOMAIN}",
                            "-keyout", str(lineage / "privkey.pem"),
                            "-out", str(lineage / "fullchain.pem")], check=True, capture_output=True)
            with self.assertRaisesRegex(ValueError, "differs"):
                inspect_certificate(DOMAIN, cert_root=other, context=self.context)

    def test_challenge_only(self):
        for path, code in (("/.well-known/acme-challenge/test-token", 200),
                           ("/.well-known/acme-challenge/missing", 404),
                           ("/", 404), ("/api/runs", 404), ("/private-file", 404)):
            conn = http.client.HTTPConnection("127.0.0.1", 18081, timeout=5)
            try:
                conn.request("GET", path, headers={"Host": DOMAIN})
                r = conn.getresponse()
                self.assertEqual(r.status, code)
                if code == 200:
                    self.assertEqual(r.read(), b"challenge-ok")
            finally:
                conn.close()


class Config(unittest.TestCase):
    def test_validation_and_public_boundary(self):
        for bad in ("*", "127.0.0.1", "a.example;\nlisten 80", "a..example", "A.example"):
            with self.assertRaises(ValueError):
                domain_name(bad)
        self.assertIn("listen 127.0.0.1:18443 ssl;", render_tls(DOMAIN))
        public = render_challenge(DOMAIN, public=True)
        self.assertIn("listen 0.0.0.0:80;", public)
        self.assertNotIn("proxy_pass", public)

    def test_atomic_rollback(self):
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / "site.conf"
            path.write_text("old")
            calls = []
            def invalid():
                raise RuntimeError("invalid")
            with self.assertRaisesRegex(RuntimeError, "invalid"):
                apply_config(path, "new", validate=invalid, reload=lambda: calls.append("reload"))
            self.assertEqual(path.read_text(), "old")
            self.assertEqual(calls, [])
            def reload():
                calls.append(path.read_text())
                if path.read_text() == "new":
                    raise RuntimeError("reload failed")
            with self.assertRaisesRegex(RuntimeError, "reload failed"):
                apply_config(path, "new", validate=lambda: None, reload=reload)
            self.assertEqual(calls, ["new", "old"])
            self.assertEqual(path.read_text(), "old")
            apply_config(path, "good", validate=lambda: None, reload=lambda: None)
            self.assertEqual(path.read_text(), "good")


if __name__ == "__main__":
    unittest.main(verbosity=2)
