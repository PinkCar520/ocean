#!/bin/sh
# Certbot executes only after successful issuance/renewal. Restrict to Ocean.
set -eu
domain=$(cat /etc/ocean-ingress/domain)
[ -n "$domain" ] || exit 1
[ "$RENEWED_LINEAGE" = "/etc/letsencrypt/live/$domain" ] || exit 0
# Serialize against operator config changes.
exec 9>/run/lock/ocean-ingress.lock
flock -x 9
nginx -t
systemctl reload nginx
