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
