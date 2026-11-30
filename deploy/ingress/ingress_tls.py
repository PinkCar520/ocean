#!/usr/bin/env python3
"""Render or explicitly install private TLS / ACME-only Nginx configuration."""
import argparse
import fcntl
import os
import pathlib
import re
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ACME_ROOT = pathlib.Path("/var/lib/ocean-ingress/acme")
LE_ROOT = pathlib.Path("/etc/letsencrypt/live")
CONF_DIR = pathlib.Path("/etc/nginx/conf.d")


def domain_name(value):
    # Exact ASCII FQDN, never a wildcard, IP address, or Nginx fragment.
    if not isinstance(value, str) or len(value) > 253 or not re.fullmatch(
        r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?", value
    ):
        raise ValueError("Expected a lower-case ASCII DNS hostname")
    return value


def safe_path(path):
    value = str(path)
    if not re.fullmatch(r"/[a-zA-Z0-9_./-]+", value) or ".." in pathlib.Path(value).parts:
        raise ValueError("Unsafe configuration path")
    return value


def render_challenge(domain, *, root=ACME_ROOT, public=False):
    domain = domain_name(domain)
    root = safe_path(root)
    listener = "0.0.0.0:80" if public else "127.0.0.1:18081"
    return f"""# ACME-only listener: no application upstreams.
server {{
    listen {listener};
    server_name {domain};
    access_log off;
    if ($host != {domain}) {{ return 421; }}
    location ~ ^/\\.well-known/acme-challenge/[A-Za-z0-9_-]+$ {{
        root {root};
        default_type text/plain;
        limit_except GET {{ deny all; }}
        try_files $uri =404;
    }}
    location / {{ return 404; }}
}}
"""


def render_tls(domain, *, cert_root=LE_ROOT):
    domain = domain_name(domain)
    lineage = safe_path(pathlib.Path(cert_root) / domain)
    # Reuse the reviewed routing/transport/security baseline. Fail if the
    # expected listener/header changes, rather than silently generating HTTP.
    source = (HERE / "ocean-staging.conf").read_text()
    replacements = {
        "# HTTP-context include. Private transport acceptance only; NOT a public site.":
            "# Generated private TLS site. Public application activation is NOT supported.",
        "listen 127.0.0.1:18080;": "listen 127.0.0.1:18443 ssl;",
        "server_name localhost 127.0.0.1;":
            f"server_name {domain};\n    ssl_certificate {lineage}/fullchain.pem;\n"
            f"    ssl_certificate_key {lineage}/privkey.pem;\n"
            "    ssl_protocols TLSv1.2 TLSv1.3;\n    ssl_session_tickets off;",
        r"if ($host !~ ^(localhost|127\.0\.0\.1)$) { return 421; }":
            f"if ($host != {domain}) {{ return 421; }}",
    }
    for old, new in replacements.items():
        if source.count(old) != 1:
            raise ValueError(f"Unexpected staging template: {old}")
        source = source.replace(old, new)
    # Allow independent coexistence with the HTTP staging listener.
    source = source.replace("$ocean_connection_upgrade", "$ocean_tls_connection_upgrade")
    return source


def atomic_write(path, content):
    fd, name = tempfile.mkstemp(prefix=".ocean-ingress-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def apply_config(path, content, *, validate, reload):
    """Rollback config on validation or reload failure; never reload invalid config."""
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError("Refusing non-regular configuration target")
    previous = path.read_bytes() if path.exists() else None
    atomic_write(path, content.encode())
    reload_attempted = False
    try:
        validate()
        reload_attempted = True
        reload()
    except BaseException:
        if previous is None:
            path.unlink()
        else:
            atomic_write(path, previous)
        if reload_attempted:
            validate()
            reload()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["challenge", "tls"])
    parser.add_argument("--domain", required=True, type=domain_name)
    parser.add_argument("--public-challenge", action="store_true",
                        help="Explicitly select IPv4 port 80 for ACME only")
    parser.add_argument("--apply", action="store_true", help="Install and reload on reviewed host")
    args = parser.parse_args()
    if args.public_challenge and args.mode != "challenge":
        parser.error("Public application listeners are not supported")
    config = (render_challenge(args.domain, public=args.public_challenge)
              if args.mode == "challenge" else render_tls(args.domain))
    if not args.apply:
        print(config, end="")
        return
    if os.geteuid() != 0:
        parser.error("--apply requires root")
    if not CONF_DIR.is_dir() or CONF_DIR.is_symlink():
        parser.error("Expected existing Nginx configuration directory")
    if args.mode == "challenge" and not ACME_ROOT.is_dir():
        parser.error("Create the root-owned ACME webroot first")
    if args.mode == "tls":
        for name in ("fullchain.pem", "privkey.pem"):
            if not (LE_ROOT / args.domain / name).is_file():
                parser.error("Obtain the certificate before installing TLS")
    with open("/run/lock/ocean-ingress.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        subprocess.run(["systemctl", "is-active", "--quiet", "nginx"], check=True, timeout=10)
        apply_config(
            CONF_DIR / f"ocean-{args.mode}.conf", config,
            validate=lambda: subprocess.run(["nginx", "-t"], check=True, timeout=30),
            reload=lambda: subprocess.run(["systemctl", "reload", "nginx"], check=True, timeout=30),
        )


if __name__ == "__main__":
    main()
