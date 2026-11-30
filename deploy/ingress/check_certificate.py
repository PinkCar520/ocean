#!/usr/bin/env python3
"""Check the live private TLS listener against the current Certbot lineage."""
import argparse
import hashlib
import pathlib
import re
import socket
import ssl
import time

from ingress_tls import LE_ROOT, domain_name


def inspect_certificate(domain, *, cert_root=LE_ROOT, context=None, port=18443, minimum_days=14):
    domain = domain_name(domain)
    pem = (pathlib.Path(cert_root) / domain / "fullchain.pem").read_text()
    leaf = re.search(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", pem, re.S)
    if not leaf:
        raise ValueError("No leaf certificate in lineage")
    expected = ssl.PEM_cert_to_DER_cert(leaf.group())
    context = context or ssl.create_default_context()
    with socket.create_connection(("127.0.0.1", port), timeout=10) as raw:
        with context.wrap_socket(raw, server_hostname=domain) as tls:
            if tls.getpeercert(binary_form=True) != expected:
                raise ValueError("Served certificate differs from active Certbot lineage")
            remaining = ssl.cert_time_to_seconds(tls.getpeercert()["notAfter"]) - time.time()
            if remaining < minimum_days * 86400:
                raise ValueError(f"Certificate expires in {remaining / 86400:.1f} days")
            return remaining / 86400, hashlib.sha256(expected).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--domain-file", type=pathlib.Path, default=pathlib.Path("/etc/ocean-ingress/domain"))
    args = parser.parse_args()
    domain = domain_name(args.domain_file.read_text().strip())
    days, fingerprint = inspect_certificate(domain)
    print(f"PASS: {domain} live certificate matches lineage; {days:.1f} days remaining; SHA256={fingerprint}")


if __name__ == "__main__":
    main()
