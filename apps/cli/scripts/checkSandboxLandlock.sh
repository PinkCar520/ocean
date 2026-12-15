#!/usr/bin/env bash
# CI-only preflight for Ocean's own Linux sandbox backend. The helper
# uses Landlock + seccomp user-notification: no user namespace, no
# AppArmor profile changes, no sysctl changes. This only verifies the
# built helper can see a usable Landlock ABI on the runner.
# References:
# https://docs.kernel.org/userspace-api/landlock.html
# https://docs.github.com/en/actions/reference/runners/github-hosted-runners
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux || "$(id -u)" == 0 ]]; then
  echo "Expected a non-root GitHub-hosted Linux runner." >&2
  exit 1
fi
helper="packages/sandbox/dist/native/ocean-sandbox-helper"
if [[ ! -x "$helper" ]]; then
  echo "::error::Sandbox helper was not built: $helper" >&2
  exit 1
fi
"$helper" --probe
echo "PASS: Ocean sandbox helper Landlock probe"
