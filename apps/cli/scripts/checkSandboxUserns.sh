#!/usr/bin/env bash
# CI-only compatibility check. Never disable AppArmor, alter a global sysctl,
# replace the distributor profile, or execute the payload without its sandbox.
# References:
# https://docs.github.com/en/actions/reference/runners/github-hosted-runners
# https://documentation.ubuntu.com/release-notes/24.04/
# https://github.com/anthropics/sandbox-runtime/issues/74
# https://packages.ubuntu.com/noble-updates/all/apparmor-profiles/filelist
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux || "$(id -u)" == 0 ]]; then
  echo "Expected a non-root GitHub-hosted Linux runner." >&2
  exit 1
fi
. /etc/os-release
if [[ "${ID:-}" != ubuntu || "${VERSION_ID:-}" != 24.04 ]]; then
  echo "This preflight targets the pinned Ubuntu 24.04 image." >&2
  exit 1
fi
probe() { timeout 10 bwrap --unshare-user --unshare-net --ro-bind / / -- /usr/bin/true; }
restriction=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
echo "Bubblewrap: $(bwrap --version)"
echo "AppArmor userns restriction: $(cat "$restriction" 2>/dev/null || echo unavailable)"
if probe; then
  echo "PASS: non-root Bubblewrap user/network namespace positive control"
  exit 0
fi
# Ubuntu ships a bwrap-specific profile granting setup capabilities and
# restricting the child. Load that vendor-owned profile if it is present.
# Do not synthesize a broader unconfined profile or relax other applications.
if [[ "$(cat "$restriction" 2>/dev/null || echo unavailable)" == 1 ]]; then
  # Noble packages this optional profile under /usr/share, unlike newer
  # releases. Prefer an existing administrator-installed vendor profile.
  for candidate in /etc/apparmor.d/bwrap-userns-restrict /usr/share/apparmor/extra-profiles/bwrap-userns-restrict; do
    [[ -f "$candidate" && ! -L "$candidate" ]] || continue
    [[ "$(stat -c %u "$candidate")" == 0 ]] || continue
    dpkg-query -S "$candidate" || continue
    echo "Loading distributor profile: $candidate"
    sudo apparmor_parser -r "$candidate"
    [[ "$(cat "$restriction")" == 1 ]]
    if probe; then
      echo "PASS: distributor Bubblewrap profile and non-root namespace probe"
      exit 0
    fi
    # Do not replace a loaded profile with an alternative on failure.
    break
  done
fi
echo "::error::Bubblewrap user/network namespace setup failed. Real SRT containment cannot be accepted on this runner."
sudo aa-status 2>/dev/null | grep -E 'apparmor module|bwrap|unprivileged_userns' || true
sudo journalctl -k --since '5 minutes ago' --no-pager 2>/dev/null | grep -E 'apparmor="DENIED".*(bwrap|userns|apply-seccomp)' | tail -n 20 || true
exit 1
