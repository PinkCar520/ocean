# Ocean Production Ingress

Status: private transport baseline only. Public activation is **not authorized** by this change.

## Ownership
Nginx (host package, managed independently of signed application releases) is the
network edge; Ocean Gateway owns identity, sessions, authorization and Agent
execution. Retain Compose loopback binds (Web 8081, Gateway 3000); no additional
public application ports. A future HTTPS site requires a reviewed domain,
DNS, ICP applicability/filing, ACME/Certbot, a separate TLS configuration,
certificate renewal validation, and explicit production approval.

## Private baseline
`deploy/ingress/ocean-staging.conf` is an HTTP-context Nginx configuration,
listening exclusively on 127.0.0.1:18080. It routes Web, API and Socket.IO
separately, replaces incoming forwarding headers and strips SSO identity headers.
It intentionally blocks metrics, known unauthenticated risky endpoints and
attachments. The staging site is not a complete public authorization policy.
Secure production cookies require HTTPS; HTTP staging is transport-only.

Disposable CI runs `python3 deploy/ingress/verify_transport.py` against real Nginx
and synthetic loopback upstreams. It tests URI routing, forwarded identity,
blocked paths, live incremental SSE and WebSocket upgrade/frame. It does not
prove real Ocean browser/CLI authentication, Socket.IO application semantics,
domain validation, or actual production reachability.

After review, an operator can install the Ubuntu Nginx package on the host
**only after confirming its default site will not expose port 80** (keep firewall
80/443 closed; remove/disable default site before enabling Nginx). Install the
reviewed, Git-blob-verified staging file root-owned 0644 under
/etc/nginx/conf.d/ocean-staging.conf. Use `nginx -t` before reload; remove the
new file and reload the last known good configuration on failure. Do not modify
Compose or the application release controller. Verify `ss -lntp` and access via
`ssh -N -L 127.0.0.1:18080:127.0.0.1:18080 <operator>@<host>`.
Do not publish this HTTP staging listener, or configure a public listener yet.

## Public activation blockers
- Audit every HTTP @Public handler; in particular MCP catalog/health/sync,
  unauthenticated model title/autocomplete/audio calls, webhook signature policy,
  and attachment access. Resolve authorization at Gateway, not merely at Nginx.
- Verify production origin/CORS, cookie/CSRF, rate limits, trust proxy and SSO
  isolation, log redaction, request size and stream timeout budgets.
- Validate real Web login, authenticated API/SSE and Socket.IO CLI/Desktop
  against HTTPS; verify negative authorization and direct-port isolation.
- Domain/DNS/filing, TLS certificate issuance/renewal and failure alerting,
  config activation with backup/rollback, independent host acceptance.
- Only then enable the public 80/443 firewall rules. Never expose database,
  Redis, Inference, Web or Gateway direct ports. Keep admin SSH restricted.

This configuration is deliberately not packaged into the signed application
bundle; host infrastructure has an independent, explicit installation boundary.

## M04/M06 — certificate lifecycle (private TLS only)

Use Ubuntu's packaged Nginx and Certbot (webroot authenticator); no Nginx
configuration editing by Certbot. The package-provided certbot.timer owns
renewal scheduling; do not install a duplicate renewal timer. The separate
Ocean certificate checker detects expiry or a certificate not loaded by Nginx.

### 1. Prerequisites and trust boundary
Choose the actual lower-case DNS hostname, obtain any required ICP filing,
confirm A points at this server and no unsupported AAAA record exists. Keep
public 443 closed. Confirm no other Nginx site serves application traffic on
80, and firewall restricts direct application ports. Use reviewed files from
an approved main commit, verified against Git blob hashes, under
/opt/ocean/ingress (root-owned, not writable by application users).
Nginx must be installed and active with its default public site disabled.
Install Certbot using the Ubuntu package and verify its timer and version.
Do not execute these steps automatically from the application CD.

### 2. ACME issuance (operator approval required for port 80)
HTTP-01 requires public port 80 for the validation and subsequent renewal.
The rendered challenge site only serves token files; all other paths return
404. Render before applying. Set DOMAIN and EMAIL to your actual values.

    sudo install -d -m 0755 /var/lib/ocean-ingress/acme /etc/ocean-ingress
    sudo python3 /opt/ocean/ingress/ingress_tls.py challenge --domain "$DOMAIN" --public-challenge
    sudo python3 /opt/ocean/ingress/ingress_tls.py challenge --domain "$DOMAIN" --public-challenge --apply

Confirm with nginx -T and ss that this is the only public HTTP site before
opening port 80 for ACME. Test from outside: a temporary token file returns
200, / and /api/runs return 404, unknown Host rejected. Remove the probe.
If port 80 cannot be permitted, do not force HTTP-01; DNS-01 automation needs
a separate reviewed DNS-provider integration.

    sudo certbot certonly --webroot -w /var/lib/ocean-ingress/acme --cert-name "$DOMAIN" -d "$DOMAIN" --non-interactive --agree-tos --email "$EMAIL" --dry-run
    sudo certbot certonly --webroot -w /var/lib/ocean-ingress/acme --cert-name "$DOMAIN" -d "$DOMAIN" --non-interactive --agree-tos --email "$EMAIL" --keep-until-expiring

Use the package's default Let's Encrypt production endpoint; verify no custom
ACME server is configured. The first command tests issuance without storing a
certificate. The second requests the actual certificate. Never copy private
keys into Git, application release bundles, or CI.

### 3. Private TLS application verification
The renderer reuses the existing staging routing rules and permits only
127.0.0.1:18443 for HTTPS. It does not implement public application activation.

    sudo python3 /opt/ocean/ingress/ingress_tls.py tls --domain "$DOMAIN" --apply
    printf '%s\n' "$DOMAIN" | sudo tee /etc/ocean-ingress/domain >/dev/null
    sudo chmod 0644 /etc/ocean-ingress/domain
    sudo python3 /opt/ocean/ingress/check_certificate.py

From a trusted workstation use an SSH local forward for 18443 and curl with
--resolve "$DOMAIN:18443:127.0.0.1" "https://$DOMAIN:18443/" (no insecure flag).
The check must validate the trusted chain, hostname, served leaf and expiry.
The apply helper locks config updates, atomically replaces its own file,
runs nginx -t before reload, and restores the previous file on failure.
If rollback reload itself fails, keep public ingress closed and inspect
systemctl status nginx and journalctl -u nginx; operator recovery required.

### 4. Renewal and health checks
After initial private TLS is active, install the reviewed hook root-owned
0755 to /etc/letsencrypt/renewal-hooks/deploy/ocean-nginx (no .sh required).
Install both certificate-check units to /etc/systemd/system, then:

    sudo systemctl daemon-reload
    sudo systemctl enable --now certbot.timer
    sudo certbot renew --cert-name "$DOMAIN" --dry-run --run-deploy-hooks
    sudo systemctl start ocean-certificate-check.service
    sudo systemctl enable --now ocean-certificate-check.timer
    systemctl list-timers certbot.timer ocean-certificate-check.timer
    sudo journalctl -u certbot.service -u ocean-certificate-check.service -n 50

The deploy hook runs nginx -t then reload under the same ingress lock only
for the selected lineage. Monitor checks actual TLS with hostname verification,
compares the current certificate to the loaded certificate, and fails below 14
days remaining. A failed unit is visible in systemd/journal; external paging
or alert delivery must be connected separately before public launch.
A real renewal must be observed in production; dry-run alone is not evidence
that the live certificate was replaced. Keep port 80 challenge-only available
for HTTP-01 renewal or explicitly migrate to a verified DNS-01 provider.

CI uses a disposable self-signed certificate trusted only by the test,
real Nginx, and synthetic HTTP upstreams; it checks TLS routing, challenge-only
behavior, expiry, served certificate mismatch, strict rendering and rollback.
It does not contact Let's Encrypt, issue a real certificate, exercise systemd on
production, or approve M05/M08. No public application listener is generated.

## Gateway security baseline (M05, partial)

The legacy global MCP registry and resource/management controllers are authenticated
in development and fail closed in production even for valid user credentials.
There is no verified operator authorization or per-user isolation for these shared
process/configuration surfaces. Do not enable them until a dedicated authorized
operator or scoped capability boundary exists. The unsigned legacy IM webhook
is development-only; do not treat a supplied signature header as verification.
Title, autocomplete, audio transcription and per-user skill installation status
require the normal Gateway authentication guard in every environment. The staging
edge continues to block global MCP, proxy, attachments and the billable/legacy
chat endpoints until real application acceptance. This deliberately restricts
legacy MCP management in production; personal MCP credentials/OAuth routes are
not affected. Catalog reads, other public routes, CORS/CSRF, trusted proxy,
rate limits and attachment ownership remain subject to review before public launch.
