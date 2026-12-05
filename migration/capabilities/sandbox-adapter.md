# R02 sandbox adapter (candidate)

On macOS/Linux, install and manage Anthropic Sandbox Runtime as a trusted Host administrator. Set OCEAN_SANDBOX_RUNTIME to the absolute path of the installed srt executable, outside writable roots. Enable with OCEAN_SANDBOX_ENABLED=1 or sandbox.enabled=true in an active settings file. Existing approvals remain mandatory.

Each Bash or PowerShell execution uses a separate SRT process with private settings and no unsandboxed retry. Network is deny-by-default. Writes are limited to workspace and approved working roots; rooted Read/Edit restrictions are projected conservatively. Unsupported sandbox fields or file patterns fail closed. Reads elsewhere follow SRT's own read model, not a workspace-only read allowlist.

Pending: pinned Node library dependency/lockfile, full settings and managed-network projection, glob semantics, unsandboxed exception UX, auto-allow, runtime dependency diagnostics, worktree repo handling, process-lifecycle certification, other shell/Host entrypoints and native Windows. The runtime must be independently installed and verified. No real SRT containment test has been executed in this migration environment.
