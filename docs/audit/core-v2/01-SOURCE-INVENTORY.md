# 源码清单 · 初始盘点

2906 条 Git Tree 记录。TS/JS 使用 TypeScript AST 提取顶层符号和模块引用。相对引用是候选调用方，入口可达性、生产调用方、重复和兼容性仍待人工归因。参考和产品目录排除项需复核与运行时的耦合。

| 路径 | 模块 | AST 顶层符号数 | 相对引用数 | 状态 / 排除原因 |
|---|---|---:|---:|---|
| `.dockerignore` | .dockerignore | — | 0 | pending |
| `.env.example` | .env.example | — | 0 | pending |
| `.github/workflows/ci.yml` | .github/workflows | — | 0 | reviewed |
| `.github/workflows/deploy.yml` | .github/workflows | — | 0 | reviewed |
| `.gitignore` | .gitignore | — | 0 | pending |
| `.gitlab-ci.yml` | .gitlab-ci.yml | — | 0 | pending |
| `.npmrc` | .npmrc | — | 0 | pending |
| `.ocean/checkpoints/a6f224b97bf49c9ba848c5fde6ab2ce5b7d1b425678015e49211718d414265b2/cdd390b9-df97-468a-a951-9f87df4988a6.json` | .ocean/checkpoints | — | 0 | pending |
| `.ocean/managed-mcp.example.json` | .ocean/managed-mcp.example.json | — | 0 | pending |
| `.ocean/managed-settings.example.json` | .ocean/managed-settings.example.json | — | 0 | pending |
| `.ocean/mcp.json` | .ocean/mcp.json | — | 0 | pending |
| `.ocean/settings.example.json` | .ocean/settings.example.json | — | 0 | pending |
| `.ocean/settings.json` | .ocean/settings.json | — | 0 | pending |
| `Agents.md` | Agents.md | — | 0 | pending |
| `CLAUDE_CODE_IMPLEMENTATION_CROSSWALK.md` | CLAUDE_CODE_IMPLEMENTATION_CROSSWALK.md | — | 0 | pending |
| `README.md` | README.md | — | 0 | pending |
| `agents/agp/examples/fix-bug.agp.md` | agents/agp | — | 0 | pending |
| `agents/agp/examples/write-prd.agp.md` | agents/agp | — | 0 | pending |
| `agents/agp/schema/agp-manifest.schema.json` | agents/agp | — | 0 | pending |
| `agents/agp/spec/AGP-1.0.md` | agents/agp | — | 0 | pending |
| `agents/agp/spec/AGP-Interactive-1.0.md` | agents/agp | — | 0 | pending |
| `agents/agp/validator/validate.js` | agents/agp | 6 | 0 | pending |
| `agents/evals/fix-bug.eval.json` | agents/evals | — | 0 | pending |
| `agents/mcp/mcp-gitlab/package.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-gitlab/src/server.ts` | agents/mcp | 3 | 0 | reviewed |
| `agents/mcp/mcp-gitlab/tsconfig.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-im/package.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-im/src/index.ts` | agents/mcp | 4 | 0 | reviewed |
| `agents/mcp/mcp-im/tsconfig.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-jenkins/package.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-jenkins/src/server.ts` | agents/mcp | 3 | 0 | reviewed |
| `agents/mcp/mcp-jenkins/tsconfig.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-zentao/package.json` | agents/mcp | — | 0 | reviewed |
| `agents/mcp/mcp-zentao/src/server.ts` | agents/mcp | 4 | 0 | reviewed |
| `agents/mcp/mcp-zentao/tsconfig.json` | agents/mcp | — | 0 | reviewed |
| `agents/memory/README.md` | agents/memory | — | 0 | pending |
| `agents/prompts/system_prompt.md` | agents/prompts | — | 0 | pending |
| `agents/skills/fix-bug/SKILL.md` | agents/skills | — | 0 | pending |
| `agents/skills/fix-bug/references/tools.md` | agents/skills | — | 0 | pending |
| `agents/skills/gitlab/SKILL.md` | agents/skills | — | 0 | pending |
| `agents/skills/gitlab/references/tools.md` | agents/skills | — | 0 | pending |
| `agents/skills/jenkins/.clawhub/origin.json` | agents/skills | — | 0 | pending |
| `agents/skills/jenkins/SKILL.md` | agents/skills | — | 0 | pending |
| `agents/skills/jenkins/_meta.json` | agents/skills | — | 0 | pending |
| `agents/skills/jenkins/scripts/jenkins.mjs` | agents/skills | 13 | 0 | pending |
| `agents/skills/package.json` | agents/skills | — | 0 | pending |
| `agents/skills/prd-designer/SKILL.md` | agents/skills | — | 0 | pending |
| `apps/cli/package.json` | apps/cli | — | 0 | pending |
| `apps/cli/src/approval/approval.spec.ts` | apps/cli | 2 | 0 | pending |
| `apps/cli/src/approval/gateway-approval.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/approval/gateway-approval.ts` | apps/cli | 2 | 2 | pending |
| `apps/cli/src/approval/ink-approval.ts` | apps/cli | 3 | 3 | pending |
| `apps/cli/src/approval/stdio-approval.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/approval/stdio-approval.ts` | apps/cli | 4 | 2 | partial-review |
| `apps/cli/src/approval/types.ts` | apps/cli | 8 | 5 | reviewed |
| `apps/cli/src/commands/mcp.ts` | apps/cli | 2 | 1 | pending |
| `apps/cli/src/commands/plugins.ts` | apps/cli | 1 | 1 | pending |
| `apps/cli/src/commands/remote.ts` | apps/cli | 9 | 2 | pending |
| `apps/cli/src/commands/sessions.ts` | apps/cli | 2 | 1 | pending |
| `apps/cli/src/commands/tasks.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/commands/voice.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/daemon.ts` | apps/cli | 4 | 1 | reviewed |
| `apps/cli/src/hooks/useOceanInput.ts` | apps/cli | 2 | 1 | pending |
| `apps/cli/src/index.ts` | apps/cli | 17 | 0 | pending |
| `apps/cli/src/llm/chat-image-middleware.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/llm/chat-image-middleware.ts` | apps/cli | 1 | 3 | reviewed |
| `apps/cli/src/llm/chat.loop.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/chat.security.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/llm/chat.streaming.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/chat.ts` | apps/cli | 18 | 11 | partial-review |
| `apps/cli/src/llm/compaction.spec.ts` | apps/cli | 4 | 0 | pending |
| `apps/cli/src/llm/compaction.ts` | apps/cli | 15 | 7 | partial-review |
| `apps/cli/src/llm/core-local-runtime.integration.spec.ts` | apps/cli | 2 | 0 | pending |
| `apps/cli/src/llm/core-local-runtime.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/core-local-runtime.ts` | apps/cli | 1 | 5 | reviewed |
| `apps/cli/src/llm/core-model-adapter.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/core-model-adapter.ts` | apps/cli | 1 | 2 | reviewed |
| `apps/cli/src/llm/core-streaming-model-adapter.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/core-streaming-model-adapter.ts` | apps/cli | 1 | 2 | reviewed |
| `apps/cli/src/llm/core-v2-decision.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/llm/gateway-run-events.ts` | apps/cli | 3 | 2 | reviewed |
| `apps/cli/src/llm/gateway-session.ts` | apps/cli | 4 | 2 | reviewed |
| `apps/cli/src/llm/microcompact.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/microcompact.ts` | apps/cli | 4 | 2 | partial-review |
| `apps/cli/src/llm/model-router.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/model-router.ts` | apps/cli | 2 | 3 | reviewed |
| `apps/cli/src/llm/recovery-state.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/recovery-state.ts` | apps/cli | 1 | 2 | reviewed |
| `apps/cli/src/llm/runtime.e2e.spec.ts` | apps/cli | 4 | 0 | pending |
| `apps/cli/src/llm/system-prompt.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/llm/system-prompt.ts` | apps/cli | 8 | 2 | pending |
| `apps/cli/src/mcp/client.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/mcp/client.ts` | apps/cli | 7 | 8 | partial-review |
| `apps/cli/src/mcp/config-store.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/mcp/config-store.ts` | apps/cli | 4 | 3 | reviewed |
| `apps/cli/src/mcp/fixtures/echo.mjs` | apps/cli | 3 | 0 | pending |
| `apps/cli/src/mcp/fixtures/resources.mjs` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/mcp/stdio-sdk-transport.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/mcp/stdio-sdk-transport.ts` | apps/cli | 3 | 2 | reviewed |
| `apps/cli/src/plugins/registry.ts` | apps/cli | 11 | 4 | pending |
| `apps/cli/src/repl.core-integration.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/repl.ts` | apps/cli | 11 | 2 | partial-review |
| `apps/cli/src/sdk.ts` | apps/cli | 2 | 0 | pending |
| `apps/cli/src/skills/availability.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/skills/availability.ts` | apps/cli | 3 | 4 | reviewed |
| `apps/cli/src/skills/core-session-skills.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/skills/core-session-skills.ts` | apps/cli | 2 | 2 | reviewed |
| `apps/cli/src/skills/loader.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/skills/loader.ts` | apps/cli | 9 | 6 | partial-review |
| `apps/cli/src/subagents/delegate.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/subagents/delegate.ts` | apps/cli | 4 | 2 | partial-review |
| `apps/cli/src/tools/base.ts` | apps/cli | 5 | 7 | pending |
| `apps/cli/src/tools/checkpoint.ts` | apps/cli | 1 | 1 | reviewed |
| `apps/cli/src/tools/core-tool-adapter.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/core-tool-adapter.ts` | apps/cli | 1 | 2 | partial-review |
| `apps/cli/src/tools/core-tool-authorization.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/core-tool-authorization.ts` | apps/cli | 2 | 3 | pending |
| `apps/cli/src/tools/core-tools.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/core-tools.ts` | apps/cli | 13 | 7 | pending |
| `apps/cli/src/tools/execution.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/tools/git-rpc.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/git-rpc.ts` | apps/cli | 1 | 2 | pending |
| `apps/cli/src/tools/index.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/index.ts` | apps/cli | 4 | 9 | partial-review |
| `apps/cli/src/tools/local/file-edit.checkpoint.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/local/file-edit.ts` | apps/cli | 2 | 3 | pending |
| `apps/cli/src/tools/local/git-agent.ts` | apps/cli | 2 | 3 | pending |
| `apps/cli/src/tools/local/git-commit-recovery.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/local/git.security.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/local/git.ts` | apps/cli | 5 | 4 | pending |
| `apps/cli/src/tools/local/git.workflow.spec.ts` | apps/cli | 3 | 0 | pending |
| `apps/cli/src/tools/local/plan.ts` | apps/cli | 2 | 1 | reviewed |
| `apps/cli/src/tools/lsp.ts` | apps/cli | 7 | 2 | pending |
| `apps/cli/src/tools/memory.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/tools/notebook-edit.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/notebook-edit.ts` | apps/cli | 4 | 2 | pending |
| `apps/cli/src/tools/notebook-rpc.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/tools/notebook-rpc.ts` | apps/cli | 2 | 4 | reviewed |
| `apps/cli/src/tools/powershell.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/tools/powershell.ts` | apps/cli | 6 | 3 | pending |
| `apps/cli/src/tools/skill-tool.ts` | apps/cli | 1 | 2 | reviewed |
| `apps/cli/src/tools/task-plan.spec.ts` | apps/cli | 1 | 0 | reviewed |
| `apps/cli/src/tools/task-plan.ts` | apps/cli | 5 | 3 | reviewed |
| `apps/cli/src/tools/web.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/types.ts` | apps/cli | 11 | 28 | pending |
| `apps/cli/src/ui/app.tsx` | apps/cli | 5 | 1 | partial-review |
| `apps/cli/src/ui/approval-prompt.tsx` | apps/cli | 4 | 1 | pending |
| `apps/cli/src/ui/auth.tsx` | apps/cli | 3 | 2 | pending |
| `apps/cli/src/ui/command-enter.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/ui/command-enter.ts` | apps/cli | 3 | 2 | pending |
| `apps/cli/src/ui/markdown/ansi.tsx` | apps/cli | 10 | 2 | pending |
| `apps/cli/src/ui/markdown/format.ts` | apps/cli | 17 | 3 | pending |
| `apps/cli/src/ui/markdown/markdown-table.tsx` | apps/cli | 9 | 1 | pending |
| `apps/cli/src/ui/markdown/markdown.tsx` | apps/cli | 9 | 1 | pending |
| `apps/cli/src/ui/mcp-panel.tsx` | apps/cli | 1 | 1 | pending |
| `apps/cli/src/ui/message-input.tsx` | apps/cli | 5 | 1 | pending |
| `apps/cli/src/ui/message-list.tsx` | apps/cli | 5 | 1 | pending |
| `apps/cli/src/ui/skills-panel.tsx` | apps/cli | 4 | 1 | pending |
| `apps/cli/src/ui/status-bar.tsx` | apps/cli | 5 | 1 | pending |
| `apps/cli/src/ui/tool-call-display.tsx` | apps/cli | 5 | 2 | pending |
| `apps/cli/src/utils/agent-execution-engine.spec.ts` | apps/cli | 2 | 0 | pending |
| `apps/cli/src/utils/agent-transcript-port.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/utils/agent-transcript-port.ts` | apps/cli | 1 | 2 | reviewed |
| `apps/cli/src/utils/auth.ts` | apps/cli | 7 | 8 | pending |
| `apps/cli/src/utils/checkpoints.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/utils/checkpoints.ts` | apps/cli | 0 | 9 | reviewed |
| `apps/cli/src/utils/cli-highlight.ts` | apps/cli | 4 | 3 | pending |
| `apps/cli/src/utils/config.ts` | apps/cli | 2 | 3 | pending |
| `apps/cli/src/utils/core-runtime-recovery.ts` | apps/cli | 6 | 1 | reviewed |
| `apps/cli/src/utils/file-system.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/utils/file-system.ts` | apps/cli | 0 | 8 | reviewed |
| `apps/cli/src/utils/git-fs.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/utils/git-fs.ts` | apps/cli | 8 | 2 | pending |
| `apps/cli/src/utils/hyperlink.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/utils/image-formats.ts` | apps/cli | 1 | 2 | pending |
| `apps/cli/src/utils/lifecycle-hooks.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/utils/lifecycle-hooks.ts` | apps/cli | 3 | 5 | pending |
| `apps/cli/src/utils/notebook-snapshots.ts` | apps/cli | 0 | 4 | reviewed |
| `apps/cli/src/utils/permission-policy.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/utils/permission-policy.ts` | apps/cli | 8 | 13 | pending |
| `apps/cli/src/utils/project-context.ts` | apps/cli | 8 | 2 | pending |
| `apps/cli/src/utils/read-large-text.ts` | apps/cli | 1 | 1 | pending |
| `apps/cli/src/utils/read-notebook.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/utils/runtime-contract.pending-tools.spec.ts` | apps/cli | 4 | 0 | pending |
| `apps/cli/src/utils/runtime-contract.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/utils/runtime-event-store.spec.ts` | apps/cli | 1 | 0 | reviewed |
| `apps/cli/src/utils/runtime-event-store.ts` | apps/cli | 2 | 3 | reviewed |
| `apps/cli/src/utils/security.spec.ts` | apps/cli | 0 | 0 | reviewed |
| `apps/cli/src/utils/security.ts` | apps/cli | 0 | 13 | reviewed |
| `apps/cli/src/utils/session-store.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/utils/session-store.ts` | apps/cli | 9 | 23 | reviewed |
| `apps/cli/src/utils/supports-hyperlinks.ts` | apps/cli | 3 | 1 | pending |
| `apps/cli/src/utils/task-manager.ts` | apps/cli | 10 | 6 | reviewed |
| `apps/cli/src/utils/tool-journal.spec.ts` | apps/cli | 0 | 0 | pending |
| `apps/cli/src/workspace-host-connection.ts` | apps/cli | 2 | 2 | reviewed |
| `apps/cli/src/workspace-host.spec.ts` | apps/cli | 1 | 0 | pending |
| `apps/cli/src/workspace-host.ts` | apps/cli | 1 | 1 | reviewed |
| `apps/cli/tsconfig.json` | apps/cli | — | 0 | pending |
| `apps/desktop/.editorconfig` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/.gitignore` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/.prettierignore` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/.prettierrc.yaml` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/README.md` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/electron-builder.yml` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/electron.vite.config.ts` | apps/desktop | 0 | 0 | reviewed |
| `apps/desktop/eslint.config.mjs` | apps/desktop | 0 | 0 | reviewed |
| `apps/desktop/package.json` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/resources/icon.png` | apps/desktop | — | 0 | 视觉或二进制资产 |
| `apps/desktop/src/main/index.ts` | apps/desktop | 3 | 0 | reviewed |
| `apps/desktop/src/main/workspace-host-identity.ts` | apps/desktop | 1 | 1 | reviewed |
| `apps/desktop/src/main/workspace-host.test.mjs` | apps/desktop | 3 | 0 | reviewed |
| `apps/desktop/src/main/workspace-host.ts` | apps/desktop | 6 | 1 | reviewed |
| `apps/desktop/src/preload/index.ts` | apps/desktop | 1 | 0 | reviewed |
| `apps/desktop/src/renderer/index.html` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/src/renderer/public/logo.svg` | apps/desktop | — | 0 | 视觉或二进制资产 |
| `apps/desktop/src/renderer/src/App.tsx` | apps/desktop | 8 | 1 | reviewed |
| `apps/desktop/src/renderer/src/index.css` | apps/desktop | — | 1 | reviewed |
| `apps/desktop/src/renderer/src/main.tsx` | apps/desktop | 0 | 0 | reviewed |
| `apps/desktop/tsconfig.json` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/tsconfig.node.json` | apps/desktop | — | 0 | reviewed |
| `apps/desktop/tsconfig.web.json` | apps/desktop | — | 0 | reviewed |
| `apps/fastapi-backend/Dockerfile` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/embedding.py` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/main.py` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/requirements.txt` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/routers/__init__.py` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/routers/audio.py` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/fastapi-backend/routers/embedding.py` | apps/fastapi-backend | — | 0 | reviewed |
| `apps/gateway/.gitignore` | apps/gateway | — | 0 | pending |
| `apps/gateway/.prettierrc` | apps/gateway | — | 0 | pending |
| `apps/gateway/Dockerfile` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/README.md` | apps/gateway | — | 0 | pending |
| `apps/gateway/database_schema_actual.txt` | apps/gateway | — | 0 | pending |
| `apps/gateway/eslint.config.mjs` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/mcp.config.json` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/nest-cli.json` | apps/gateway | — | 0 | pending |
| `apps/gateway/package.json` | apps/gateway | — | 0 | pending |
| `apps/gateway/prisma.config.js` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260420030753_add_rag_and_tracing/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260605032918_change_embedding_to_vector/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260914043000_add_agent_run_foundation/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000000_add_run_step/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000001_add_run_approval/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000002_add_run_priority/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000003_add_run_artifact/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000004_drop_session_legacy_run_fields/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000005_add_space_boundary/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000006_finalize_space_boundary/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000007_add_code_projection/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000008_add_work_projection/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000009_add_terminal_projection/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000010_add_life_projection/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260915000011_add_audit_logs/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260916000001_add_skill_versioning/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260916000002_approval_detach_run/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20260916000003_drop_approval_requests/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261116000001_run_ownership/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261116000002_approval_binding/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261116000003_tool_idempotency/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261117000001_subagent_runs/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261118000001_session_workspace_path/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261118000002_session_workspace_snapshot/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261118000003_reusable_workspaces/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000004_workspace_hosts/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000005_login_sessions/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000006_login_session_activity/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000007_conversation_metadata/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000008_conversation_pin/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000009_conversation_share/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261119000010_public_conversation_share/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261121000001_run_schedules/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261121000002_session_active_skill/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261122000000_runtime_core_events/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/20261122010000_tool_idempotency_backfill/migration.sql` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/migrations/migration_lock.toml` | apps/gateway | — | 0 | reviewed |
| `apps/gateway/prisma/schema.prisma` | apps/gateway | — | 0 | partial-review |
| `apps/gateway/scripts/backup.sh` | apps/gateway | — | 0 | pending |
| `apps/gateway/scripts/smoke-6f.cjs` | apps/gateway | 15 | 0 | pending |
| `apps/gateway/scripts/smoke-7b-audit.cjs` | apps/gateway | 8 | 0 | pending |
| `apps/gateway/scripts/smoke-7c-privacy.cjs` | apps/gateway | 7 | 0 | pending |
| `apps/gateway/scripts/smoke-e2e.cjs` | apps/gateway | 12 | 0 | pending |
| `apps/gateway/scripts/test-space-isolation.cjs` | apps/gateway | 16 | 0 | pending |
| `apps/gateway/scripts/test_prisma.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/scripts/verify-postgres.sh` | apps/gateway | — | 0 | partial-review |
| `apps/gateway/src/ai/ai-sdk-model-gateway.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/ai/ai-sdk-model-gateway.ts` | apps/gateway | 2 | 4 | pending |
| `apps/gateway/src/ai/ai.module.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/ai/chat-image-middleware.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/ai/model-gateway.ts` | apps/gateway | 7 | 7 | reviewed |
| `apps/gateway/src/ai/model.factory.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/ai/model.factory.ts` | apps/gateway | 5 | 3 | pending |
| `apps/gateway/src/ai/sim-model-gateway.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/ai/tool-aliases.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/ai/tool-aliases.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/app.controller.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/app.controller.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/src/app.module.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/app.service.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/artifact/artifact.store.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/artifact/artifact.store.ts` | apps/gateway | 2 | 9 | pending |
| `apps/gateway/src/audit/audit.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/audit/audit.module.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/audit/audit.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/audit/audit.service.ts` | apps/gateway | 2 | 8 | pending |
| `apps/gateway/src/auth/api-key.service.ts` | apps/gateway | 4 | 6 | pending |
| `apps/gateway/src/auth/auth-cookie.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/auth/auth-cookie.ts` | apps/gateway | 3 | 6 | pending |
| `apps/gateway/src/auth/auth.controller.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/src/auth/auth.module.ts` | apps/gateway | 1 | 4 | pending |
| `apps/gateway/src/auth/auth.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/auth/auth.service.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/auth/jwt.strategy.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/auth/login-location.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/auth/login-location.ts` | apps/gateway | 2 | 2 | pending |
| `apps/gateway/src/auth/oauth.controller.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/src/auth/oauth.service.ts` | apps/gateway | 2 | 2 | pending |
| `apps/gateway/src/auth/sso-trust.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/auth/sso-trust.ts` | apps/gateway | 5 | 2 | pending |
| `apps/gateway/src/auth/sso.guard.ts` | apps/gateway | 2 | 13 | pending |
| `apps/gateway/src/auth/user.service.ts` | apps/gateway | 1 | 7 | pending |
| `apps/gateway/src/chat/chat.controller.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/chat/chat.controller.ts` | apps/gateway | 6 | 3 | reviewed |
| `apps/gateway/src/chat/chat.module.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/chat/chat.service.spec.ts` | apps/gateway | 2 | 0 | pending |
| `apps/gateway/src/chat/chat.service.ts` | apps/gateway | 6 | 5 | reviewed |
| `apps/gateway/src/chat/device-rpc.dispatcher.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/chat/orchestrator.service.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/chat/rpc.gateway.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/chat/rpc.gateway.ts` | apps/gateway | 2 | 11 | reviewed |
| `apps/gateway/src/chat/rpc.module.ts` | apps/gateway | 1 | 4 | reviewed |
| `apps/gateway/src/chat/zentao.service.spec.ts` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/src/code/code.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/code/code.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/code/code.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/code/code.service.ts` | apps/gateway | 3 | 3 | pending |
| `apps/gateway/src/config/env.validation.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/config/env.validation.ts` | apps/gateway | 5 | 2 | pending |
| `apps/gateway/src/life/life.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/life/life.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/life/life.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/life/life.service.ts` | apps/gateway | 2 | 3 | pending |
| `apps/gateway/src/main.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/mcp-server/mcp-health.scheduler.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/mcp-server/mcp-resources.controller.ts` | apps/gateway | 2 | 1 | reviewed |
| `apps/gateway/src/mcp-server/mcp-server.controller.ts` | apps/gateway | 2 | 1 | reviewed |
| `apps/gateway/src/mcp-server/mcp-server.module.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/mcp-server/mcp-server.service.ts` | apps/gateway | 3 | 4 | reviewed |
| `apps/gateway/src/mcp-server/seed-mcp-servers.ts` | apps/gateway | 4 | 0 | pending |
| `apps/gateway/src/mcp/mcp-client.manager.spec.ts` | apps/gateway | 1 | 0 | reviewed |
| `apps/gateway/src/mcp/mcp-client.manager.ts` | apps/gateway | 3 | 7 | partial-review |
| `apps/gateway/src/mcp/mcp-client.pool.spec.ts` | apps/gateway | 2 | 0 | reviewed |
| `apps/gateway/src/mcp/mcp-client.pool.ts` | apps/gateway | 5 | 9 | reviewed |
| `apps/gateway/src/mcp/mcp-config.loader.spec.ts` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/src/mcp/mcp-config.loader.ts` | apps/gateway | 3 | 3 | reviewed |
| `apps/gateway/src/mcp/mcp-config.watcher.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/mcp/mcp-credentials.controller.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/mcp/mcp-credentials.service.spec.ts` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/src/mcp/mcp-credentials.service.ts` | apps/gateway | 1 | 4 | reviewed |
| `apps/gateway/src/mcp/mcp-oauth.controller.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/mcp/mcp-oauth.service.spec.ts` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/src/mcp/mcp-oauth.service.ts` | apps/gateway | 5 | 5 | reviewed |
| `apps/gateway/src/mcp/mcp-transport.factory.ts` | apps/gateway | 5 | 1 | reviewed |
| `apps/gateway/src/mcp/mcp.module.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/mcp/mcp.types.ts` | apps/gateway | 11 | 4 | reviewed |
| `apps/gateway/src/obs/metrics.module.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/obs/metrics.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/obs/metrics.service.ts` | apps/gateway | 3 | 8 | pending |
| `apps/gateway/src/prisma/prisma.module.ts` | apps/gateway | 1 | 6 | reviewed |
| `apps/gateway/src/privacy/privacy.controller.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/privacy/privacy.controller.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/privacy/privacy.module.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/privacy/privacy.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/privacy/privacy.service.ts` | apps/gateway | 1 | 4 | pending |
| `apps/gateway/src/proxy/proxy.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/proxy/proxy.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/rag/knowledge-project.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/rag/pii.service.ts` | apps/gateway | 2 | 2 | pending |
| `apps/gateway/src/rag/rag.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/rag/rag.module.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/rag/rag.service.ts` | apps/gateway | 1 | 6 | pending |
| `apps/gateway/src/run/approval-maintenance.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/run/approval-maintenance.service.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/run/cron.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/run/cron.ts` | apps/gateway | 3 | 2 | pending |
| `apps/gateway/src/run/external-approval.controller.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/run/outbox.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/run/outbox.service.ts` | apps/gateway | 3 | 9 | reviewed |
| `apps/gateway/src/run/run-inquiry.ts` | apps/gateway | 3 | 3 | reviewed |
| `apps/gateway/src/run/run-schedule.controller.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/run/run-schedule.service.ts` | apps/gateway | 2 | 5 | pending |
| `apps/gateway/src/run/run.controller.spec.ts` | apps/gateway | 2 | 0 | pending |
| `apps/gateway/src/run/run.controller.ts` | apps/gateway | 1 | 4 | reviewed |
| `apps/gateway/src/run/run.module.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/run/run.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/run/run.service.ts` | apps/gateway | 6 | 9 | reviewed |
| `apps/gateway/src/run/runtime-event-store.spec.ts` | apps/gateway | 0 | 0 | reviewed |
| `apps/gateway/src/run/runtime-event-store.ts` | apps/gateway | 1 | 5 | reviewed |
| `apps/gateway/src/run/subagent-policy.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/run/subagent-policy.ts` | apps/gateway | 7 | 5 | reviewed |
| `apps/gateway/src/run/subagent-runs.controller.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/run/subagent-runs.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/run/subagent-runs.service.ts` | apps/gateway | 3 | 8 | partial-review |
| `apps/gateway/src/runtime/context.assembler.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/context.assembler.ts` | apps/gateway | 2 | 3 | pending |
| `apps/gateway/src/runtime/model.registry.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/model.registry.ts` | apps/gateway | 2 | 3 | pending |
| `apps/gateway/src/runtime/policy.evaluator.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/policy.evaluator.ts` | apps/gateway | 1 | 4 | pending |
| `apps/gateway/src/runtime/prompt.composer.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/prompt.composer.ts` | apps/gateway | 1 | 3 | partial-review |
| `apps/gateway/src/runtime/skill.resolver.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/skill.resolver.ts` | apps/gateway | 4 | 4 | pending |
| `apps/gateway/src/runtime/tool.runtime.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/runtime/tool.runtime.ts` | apps/gateway | 1 | 3 | partial-review |
| `apps/gateway/src/sandbox/egress-policy.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/sandbox/egress-policy.ts` | apps/gateway | 0 | 6 | pending |
| `apps/gateway/src/session/conversation-share.controller.ts` | apps/gateway | 5 | 1 | pending |
| `apps/gateway/src/session/conversation-share.service.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/session/conversation-share.service.ts` | apps/gateway | 4 | 3 | pending |
| `apps/gateway/src/session/session.controller.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/session/session.module.ts` | apps/gateway | 1 | 3 | reviewed |
| `apps/gateway/src/session/session.service.spec.ts` | apps/gateway | 3 | 0 | pending |
| `apps/gateway/src/session/session.service.ts` | apps/gateway | 2 | 6 | reviewed |
| `apps/gateway/src/skill-registry/seed-skills.ts` | apps/gateway | 5 | 0 | pending |
| `apps/gateway/src/skill-registry/skill-import.service.ts` | apps/gateway | 3 | 2 | reviewed |
| `apps/gateway/src/skill-registry/skill-registry.module.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/skill-registry/skill-sync.service.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/skill-registry/skill.controller.ts` | apps/gateway | 2 | 1 | reviewed |
| `apps/gateway/src/skill-registry/skill.service.ts` | apps/gateway | 4 | 4 | pending |
| `apps/gateway/src/skill/enterprise-governance.types.ts` | apps/gateway | 6 | 0 | pending |
| `apps/gateway/src/skill/interactive.manager.ts` | apps/gateway | 1 | 4 | reviewed |
| `apps/gateway/src/skill/permission-parity.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/skill/permission.controller.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/src/skill/permission.module.ts` | apps/gateway | 1 | 2 | pending |
| `apps/gateway/src/skill/permission.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/skill/permission.service.ts` | apps/gateway | 2 | 11 | pending |
| `apps/gateway/src/skill/permission.types.ts` | apps/gateway | 0 | 4 | pending |
| `apps/gateway/src/skill/skill.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/skill/skill.loader.ts` | apps/gateway | 3 | 8 | partial-review |
| `apps/gateway/src/skill/skill.module.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/skill/skill.orchestrator.ts` | apps/gateway | 2 | 5 | partial-review |
| `apps/gateway/src/skill/workspace-policy.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/skill/workspace-policy.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/space/space.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/space/space.module.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/space/space.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/space/space.service.ts` | apps/gateway | 2 | 16 | pending |
| `apps/gateway/src/tool/builtin.tools.ts` | apps/gateway | 9 | 1 | pending |
| `apps/gateway/src/tool/capability.registry.ts` | apps/gateway | 4 | 0 | pending |
| `apps/gateway/src/tool/checkpoint.service.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/tool/core-agent-runtime.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/core-agent-runtime.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/tool/core-tool-authorization.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/core-tool-authorization.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/tool/core-tool-host.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/core-tool-host.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/tool/device-rpc.broker.ts` | apps/gateway | 4 | 7 | reviewed |
| `apps/gateway/src/tool/device-rpc.postgres.integration.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/tool/device-rpc.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/device.tools.ts` | apps/gateway | 10 | 3 | reviewed |
| `apps/gateway/src/tool/mcp-resource.tools.ts` | apps/gateway | 7 | 2 | reviewed |
| `apps/gateway/src/tool/tool.module.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/tool/tool.registry.contract.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/tool.registry.device.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/tool/tool.registry.ts` | apps/gateway | 1 | 13 | reviewed |
| `apps/gateway/src/tool/tool.types.ts` | apps/gateway | 4 | 10 | reviewed |
| `apps/gateway/src/tracing/otel-sdk.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/src/tracing/tracing.module.ts` | apps/gateway | 1 | 3 | pending |
| `apps/gateway/src/tracing/tracing.service.ts` | apps/gateway | 1 | 4 | pending |
| `apps/gateway/src/upload/upload.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/upload/upload.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/user/user.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/user/user.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/work/work.controller.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/work/work.module.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/work/work.service.spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/src/work/work.service.ts` | apps/gateway | 4 | 3 | pending |
| `apps/gateway/src/worker/core-lifecycle.spec.ts` | apps/gateway | 1 | 0 | reviewed |
| `apps/gateway/src/worker/core-lifecycle.ts` | apps/gateway | 1 | 5 | reviewed |
| `apps/gateway/src/worker/gateway-hooks.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/worker/gateway-hooks.ts` | apps/gateway | 8 | 5 | pending |
| `apps/gateway/src/worker/main.ts` | apps/gateway | 1 | 0 | reviewed |
| `apps/gateway/src/worker/run-ownership.postgres.integration.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/worker/run-ownership.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/worker/run-ownership.ts` | apps/gateway | 3 | 4 | reviewed |
| `apps/gateway/src/worker/run-runner.spec.ts` | apps/gateway | 4 | 0 | pending |
| `apps/gateway/src/worker/run-runner.ts` | apps/gateway | 5 | 7 | reviewed |
| `apps/gateway/src/worker/run-schedule-dispatcher.ts` | apps/gateway | 1 | 1 | pending |
| `apps/gateway/src/worker/tool-executor.spec.ts` | apps/gateway | 2 | 0 | pending |
| `apps/gateway/src/worker/tool-executor.ts` | apps/gateway | 4 | 5 | reviewed |
| `apps/gateway/src/worker/tool-idempotency.postgres.integration.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/worker/tool-outcome-reconciler.spec.ts` | apps/gateway | 2 | 0 | pending |
| `apps/gateway/src/worker/tool-outcome-reconciler.ts` | apps/gateway | 3 | 4 | reviewed |
| `apps/gateway/src/worker/worker-agent-tools.ts` | apps/gateway | 2 | 1 | reviewed |
| `apps/gateway/src/worker/worker.module.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/worker/worker.service.spec.ts` | apps/gateway | 3 | 0 | pending |
| `apps/gateway/src/worker/worker.service.ts` | apps/gateway | 1 | 5 | reviewed |
| `apps/gateway/src/workspace/workspace-host.controller.ts` | apps/gateway | 1 | 1 | reviewed |
| `apps/gateway/src/workspace/workspace-host.service.spec.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/src/workspace/workspace-host.service.ts` | apps/gateway | 3 | 4 | reviewed |
| `apps/gateway/src/workspace/workspace.controller.ts` | apps/gateway | 2 | 1 | reviewed |
| `apps/gateway/src/workspace/workspace.module.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/workspace/workspace.service.spec.ts` | apps/gateway | 2 | 0 | pending |
| `apps/gateway/src/workspace/workspace.service.ts` | apps/gateway | 3 | 3 | reviewed |
| `apps/gateway/src/zentao/zentao.module.ts` | apps/gateway | 1 | 2 | reviewed |
| `apps/gateway/src/zentao/zentao.service.ts` | apps/gateway | 1 | 4 | reviewed |
| `apps/gateway/test-data-stream.js` | apps/gateway | 3 | 0 | pending |
| `apps/gateway/test-skill.ts` | apps/gateway | 5 | 0 | pending |
| `apps/gateway/test-stream-methods.js` | apps/gateway | 4 | 0 | pending |
| `apps/gateway/test-stream-methods.ts` | apps/gateway | 1 | 0 | pending |
| `apps/gateway/test/app.e2e-spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/test/fault-regression.md` | apps/gateway | — | 0 | pending |
| `apps/gateway/test/fixtures/crash-worker.cjs` | apps/gateway | 13 | 0 | pending |
| `apps/gateway/test/fixtures/provider-contract.ts` | apps/gateway | 2 | 1 | pending |
| `apps/gateway/test/jest-e2e.json` | apps/gateway | — | 0 | pending |
| `apps/gateway/test/live-provider.live-spec.ts` | apps/gateway | 0 | 0 | pending |
| `apps/gateway/test/worker.postgres.e2e-spec.ts` | apps/gateway | 1 | 0 | partial-review |
| `apps/gateway/tsconfig.build.json` | apps/gateway | — | 0 | pending |
| `apps/gateway/tsconfig.json` | apps/gateway | — | 0 | pending |
| `apps/web/.gitignore` | apps/web | — | 0 | pending |
| `apps/web/AGENTS.md` | apps/web | — | 0 | pending |
| `apps/web/CLAUDE.md` | apps/web | — | 0 | pending |
| `apps/web/Dockerfile` | apps/web | — | 0 | pending |
| `apps/web/README.md` | apps/web | — | 0 | pending |
| `apps/web/eslint.config.js` | apps/web | 0 | 0 | pending |
| `apps/web/next-env.d.ts` | apps/web | 0 | 0 | pending |
| `apps/web/next.config.ts` | apps/web | 2 | 0 | pending |
| `apps/web/package.json` | apps/web | — | 0 | pending |
| `apps/web/postcss.config.mjs` | apps/web | 0 | 0 | pending |
| `apps/web/public/favicon.svg` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/public/icons.svg` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/public/logo.png` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/public/logo.svg` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/src/App.tsx` | apps/web | 18 | 2 | pending |
| `apps/web/src/app/actions/auth.ts` | apps/web | 4 | 2 | pending |
| `apps/web/src/app/actions/gateway.ts` | apps/web | 1 | 3 | reviewed |
| `apps/web/src/app/actions/projects.ts` | apps/web | 2 | 1 | pending |
| `apps/web/src/app/actions/sessions.ts` | apps/web | 3 | 1 | reviewed |
| `apps/web/src/app/actions/skills.ts` | apps/web | 2 | 1 | pending |
| `apps/web/src/app/app/chat/[id]/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/chats/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/layout.tsx` | apps/web | 2 | 0 | pending |
| `apps/web/src/app/app/loading.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/projects/[id]/loading.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/projects/[id]/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/projects/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/skills/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/skills/studio/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/app/workflows/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/auth/page.tsx` | apps/web | 3 | 0 | pending |
| `apps/web/src/app/error.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/layout.tsx` | apps/web | 2 | 0 | pending |
| `apps/web/src/app/not-found.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/page.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/shared/chat/[id]/page.tsx` | apps/web | 2 | 0 | pending |
| `apps/web/src/app/shared/not-found.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/app/shared/public/[id]/page.tsx` | apps/web | 2 | 0 | pending |
| `apps/web/src/assets/hero.png` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/src/assets/react.svg` | apps/web | — | 0 | 视觉或二进制资产 |
| `apps/web/src/components/AppLoading.tsx` | apps/web | 1 | 0 | pending |
| `apps/web/src/components/ApprovalPanel.tsx` | apps/web | 2 | 1 | reviewed |
| `apps/web/src/components/AuthClient.tsx` | apps/web | 1 | 1 | pending |
| `apps/web/src/components/LandingPage.tsx` | apps/web | 1 | 1 | pending |
| `apps/web/src/components/LifeProjection.tsx` | apps/web | 5 | 0 | pending |
| `apps/web/src/components/ServerOceanShell.tsx` | apps/web | 1 | 1 | pending |
| `apps/web/src/components/SharedConversationSnapshot.tsx` | apps/web | 2 | 2 | pending |
| `apps/web/src/components/SpaceSwitcher.tsx` | apps/web | 2 | 1 | pending |
| `apps/web/src/components/WorkProjection.tsx` | apps/web | 0 | 1 | pending |
| `apps/web/src/index.css` | apps/web | — | 1 | pending |
| `apps/web/src/lib/server-session.ts` | apps/web | 6 | 3 | pending |
| `apps/web/src/locales/en.json` | apps/web | — | 0 | pending |
| `apps/web/src/locales/zh.json` | apps/web | — | 0 | pending |
| `apps/web/src/proxy.ts` | apps/web | 3 | 0 | pending |
| `apps/web/tsconfig.json` | apps/web | — | 0 | pending |
| `docker-compose.prod.yml` | docker-compose.prod.yml | — | 0 | reviewed |
| `docker-compose.yml` | docker-compose.yml | — | 0 | reviewed |
| `docs/Library/DESIGN.md` | docs/Library | — | 0 | pending |
| `docs/Library/code.html` | docs/Library | — | 0 | pending |
| `docs/Library/screen.png` | docs/Library | — | 0 | 视觉或二进制资产 |
| `docs/Ocean_Skill_System_PRD.md` | docs/Ocean_Skill_System_PRD.md | — | 0 | pending |
| `docs/PITCH_DECK.md` | docs/PITCH_DECK.md | — | 0 | pending |
| `docs/UCLAW_VS_JD_MAPPING.md` | docs/UCLAW_VS_JD_MAPPING.md | — | 0 | pending |
| `docs/ai-skill-roadmap.jsx` | docs/ai-skill-roadmap.jsx | 4 | 0 | pending |
| `docs/architecture/MCP_CAPABILITY_COMPARISON.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/MCP_UPGRADE_REPORT.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/MCP_UPGRADE_SUMMARY.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/UClaw_PRD_and_Architecture.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/developer-agent-mvp.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/session-workspace-requirements.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/uclaw_architecture_mcp_skill.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/ADR.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/ARCHITECTURE.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/MIGRATION_PLAN.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/README.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/fastapi-worker.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/runbook.md` | docs/architecture | — | 0 | pending |
| `docs/architecture/v2/worker-design-reference.md` | docs/architecture | — | 0 | pending |
| `docs/assets/a_high_fidelity_hero_illustration_for_an_enterprise_ai_platform_called_lucid./screen.png` | docs/assets | — | 0 | 视觉或二进制资产 |
| `docs/assets/a_minimalist_3d_icon_set_representing_intelligent_workflows._abstract_geometric/screen.png` | docs/assets | — | 0 | 视觉或二进制资产 |
| `docs/assets/a_visualization_of_a_global_knowledge_graph._a_network_of_interconnected_nodes/screen.png` | docs/assets | — | 0 | 视觉或二进制资产 |
| `docs/assets/kinetic_logic/DESIGN.md` | docs/assets | — | 0 | pending |
| `docs/audits/T17-core-behavior-acceptance.md` | docs/audits | — | 0 | pending |
| `docs/audits/claude-code-migration-final.md` | docs/audits | — | 0 | pending |
| `docs/deployment/DOCKER_MCP_DEPLOYMENT.md` | docs/deployment | — | 0 | pending |
| `docs/deployment/QUICK_START.md` | docs/deployment | — | 0 | pending |
| `docs/dialog/AI_TYPEAHEAD_DESIGN.md` | docs/dialog | — | 0 | pending |
| `docs/dialog/DESIGN.md` | docs/dialog | — | 0 | pending |
| `docs/dialog/IXD_REQUIREMENTS.md` | docs/dialog | — | 0 | pending |
| `docs/dialog/code.html` | docs/dialog | — | 0 | pending |
| `docs/dialog/screen.png` | docs/dialog | — | 0 | 视觉或二进制资产 |
| `docs/generative-ui-gen2-requirements.md` | docs/generative-ui-gen2-requirements.md | — | 0 | pending |
| `docs/it/DESIGN.md` | docs/it | — | 0 | pending |
| `docs/it/code.html` | docs/it | — | 0 | pending |
| `docs/it/screen.png` | docs/it | — | 0 | 视觉或二进制资产 |
| `docs/knowIedge/DESIGN.md` | docs/knowIedge | — | 0 | pending |
| `docs/knowIedge/code.html` | docs/knowIedge | — | 0 | pending |
| `docs/knowIedge/screen.png` | docs/knowIedge | — | 0 | 视觉或二进制资产 |
| `docs/lucid/DESIGN.md` | docs/lucid | — | 0 | pending |
| `docs/lucid/code.html` | docs/lucid | — | 0 | pending |
| `docs/lucid/screen.png` | docs/lucid | — | 0 | 视觉或二进制资产 |
| `docs/newChat/DESIGN.md` | docs/newChat | — | 0 | pending |
| `docs/newChat/screen.png` | docs/newChat | — | 0 | 视觉或二进制资产 |
| `docs/product-design-development-standards.md` | docs/product-design-development-standards.md | — | 0 | pending |
| `docs/references/anthropic-team-workflow-guide.md` | docs/references | — | 0 | pending |
| `docs/settings/DESIGN.md` | docs/settings | — | 0 | pending |
| `docs/settings/code.html` | docs/settings | — | 0 | pending |
| `docs/settings/screen.png` | docs/settings | — | 0 | 视觉或二进制资产 |
| `docs/skill-mcp-library/IMPROVEMENTS.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PHASE1_TEST.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PHASE2_TEST.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PHASE3.2_TEST.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PHASE3_TEST.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PHASE4_TEST.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/PRD.md` | docs/skill-mcp-library | — | 0 | pending |
| `docs/skill-mcp-library/WEB_TEST_GUIDE.md` | docs/skill-mcp-library | — | 0 | pending |
| `migration/capabilities/acceptance-operations.md` | migration/capabilities | — | 0 | pending |
| `migration/capabilities/delivery-plan.md` | migration/capabilities | — | 0 | pending |
| `migration/capabilities/manifest.json` | migration/capabilities | — | 0 | pending |
| `migration/capabilities/mcp-oauth.md` | migration/capabilities | — | 0 | pending |
| `migration/capabilities/reference-inventory.json` | migration/capabilities | — | 0 | pending |
| `migration/capabilities/subagents-checkpoints-tokenizer.md` | migration/capabilities | — | 0 | pending |
| `migration/core-v2/execution-state.json` | migration/core-v2 | — | 0 | pending |
| `ocean-audit.bundle` | ocean-audit.bundle | — | 0 | Git bundle，仓库对象归档，非运行时源码 |
| `package.json` | package.json | — | 0 | reviewed |
| `packages/contracts/generate_swift.py` | packages/contracts | — | 0 | pending |
| `packages/contracts/openapi.yaml` | packages/contracts | — | 0 | pending |
| `packages/contracts/package.json` | packages/contracts | — | 0 | reviewed |
| `packages/contracts/schemas/domain.schema.json` | packages/contracts | — | 0 | pending |
| `packages/contracts/src/chat.spec.ts` | packages/contracts | 0 | 0 | pending |
| `packages/contracts/src/chat.ts` | packages/contracts | 9 | 1 | reviewed |
| `packages/contracts/src/domain.spec.ts` | packages/contracts | 2 | 0 | pending |
| `packages/contracts/src/domain.ts` | packages/contracts | 21 | 1 | pending |
| `packages/contracts/src/index.ts` | packages/contracts | 0 | 4 | pending |
| `packages/contracts/src/lsp.ts` | packages/contracts | 2 | 1 | reviewed |
| `packages/contracts/src/run.spec.ts` | packages/contracts | 0 | 0 | pending |
| `packages/contracts/src/run.ts` | packages/contracts | 33 | 1 | reviewed |
| `packages/contracts/src/space.ts` | packages/contracts | 4 | 2 | pending |
| `packages/contracts/src/ui.spec.ts` | packages/contracts | 0 | 0 | pending |
| `packages/contracts/src/ui.ts` | packages/contracts | 75 | 1 | pending |
| `packages/contracts/src/workspace.spec.ts` | packages/contracts | 1 | 0 | pending |
| `packages/contracts/src/workspace.ts` | packages/contracts | 13 | 2 | reviewed |
| `packages/contracts/tsconfig.json` | packages/contracts | — | 0 | pending |
| `packages/shared/core/package.json` | packages/shared/core | — | 0 | pending |
| `packages/shared/core/src/agent-execution-engine.ts` | packages/shared/core | 21 | 2 | reviewed |
| `packages/shared/core/src/agent-execution-protocol.spec.ts` | packages/shared/core | 1 | 0 | pending |
| `packages/shared/core/src/agent-runtime.ts` | packages/shared/core | 3 | 3 | reviewed |
| `packages/shared/core/src/bash-parser.d.ts` | packages/shared/core | 1 | 0 | pending |
| `packages/shared/core/src/context-engine.spec.ts` | packages/shared/core | 0 | 0 | pending |
| `packages/shared/core/src/context-engine.ts` | packages/shared/core | 10 | 3 | reviewed |
| `packages/shared/core/src/filesystem/checkpoints.ts` | packages/shared/core | 6 | 0 | reviewed |
| `packages/shared/core/src/filesystem/file-system.ts` | packages/shared/core | 2 | 1 | reviewed |
| `packages/shared/core/src/filesystem/notebook-snapshots.ts` | packages/shared/core | 2 | 1 | reviewed |
| `packages/shared/core/src/filesystem/security.ts` | packages/shared/core | 4 | 1 | reviewed |
| `packages/shared/core/src/index.ts` | packages/shared/core | 10 | 0 | pending |
| `packages/shared/core/src/managed-permission-settings.ts` | packages/shared/core | 2 | 1 | pending |
| `packages/shared/core/src/network/egress-policy.ts` | packages/shared/core | 2 | 2 | pending |
| `packages/shared/core/src/network/mcp-pagination.ts` | packages/shared/core | 3 | 1 | reviewed |
| `packages/shared/core/src/network/web-fetch.ts` | packages/shared/core | 4 | 1 | pending |
| `packages/shared/core/src/permission-policy.ts` | packages/shared/core | 30 | 1 | pending |
| `packages/shared/core/src/runtime-contract.ts` | packages/shared/core | 12 | 5 | reviewed |
| `packages/shared/core/src/runtime-memory-store.ts` | packages/shared/core | 1 | 2 | reviewed |
| `packages/shared/core/src/session-permission-grants.ts` | packages/shared/core | 5 | 1 | pending |
| `packages/shared/core/src/shell-ast.ts` | packages/shared/core | 2 | 2 | pending |
| `packages/shared/core/src/skills-runtime.ts` | packages/shared/core | 4 | 1 | reviewed |
| `packages/shared/core/src/tokenizer.ts` | packages/shared/core | 3 | 1 | reviewed |
| `packages/shared/core/src/tool-runtime.ts` | packages/shared/core | 5 | 2 | reviewed |
| `packages/shared/core/src/ui-protocol.ts` | packages/shared/core | 0 | 1 | reviewed |
| `packages/shared/core/tsconfig.json` | packages/shared/core | — | 0 | pending |
| `packages/shared/sandbox/package.json` | packages/shared/sandbox | — | 0 | pending |
| `packages/shared/sandbox/src/index.ts` | packages/shared/sandbox | 1 | 0 | pending |
| `packages/shared/sandbox/tsconfig.json` | packages/shared/sandbox | — | 0 | pending |
| `packages/test-rpc.ts` | packages/test-rpc.ts | 2 | 0 | pending |
| `packages/tools/gitlab/package.json` | packages/tools | — | 0 | reviewed |
| `packages/tools/gitlab/src/index.test.ts` | packages/tools | 0 | 0 | reviewed |
| `packages/tools/gitlab/src/index.ts` | packages/tools | 8 | 1 | reviewed |
| `packages/tools/gitlab/tsconfig.json` | packages/tools | — | 0 | reviewed |
| `packages/tools/jenkins/package.json` | packages/tools | — | 0 | reviewed |
| `packages/tools/jenkins/src/index.test.ts` | packages/tools | 0 | 0 | reviewed |
| `packages/tools/jenkins/src/index.ts` | packages/tools | 4 | 1 | reviewed |
| `packages/tools/jenkins/tsconfig.json` | packages/tools | — | 0 | reviewed |
| `packages/tools/zentao/package.json` | packages/tools | — | 0 | reviewed |
| `packages/tools/zentao/src/index.ts` | packages/tools | 2 | 0 | reviewed |
| `packages/tools/zentao/tsconfig.json` | packages/tools | — | 0 | reviewed |
| `packages/ui/clean-chatinput.cjs` | packages/ui | 10 | 0 | pending |
| `packages/ui/fixJSX.cjs` | packages/ui | 9 | 0 | pending |
| `packages/ui/package.json` | packages/ui | — | 0 | reviewed |
| `packages/ui/patch.py` | packages/ui | — | 0 | pending |
| `packages/ui/refactor-chatinput.cjs` | packages/ui | 17 | 0 | pending |
| `packages/ui/removeHandlers.cjs` | packages/ui | 7 | 0 | pending |
| `packages/ui/removeJSX.cjs` | packages/ui | 8 | 0 | pending |
| `packages/ui/src/assets/hero.png` | packages/ui | — | 0 | 视觉或二进制资产 |
| `packages/ui/src/assets/react.svg` | packages/ui | — | 0 | 视觉或二进制资产 |
| `packages/ui/src/components/AllChatsManager.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/ApprovalCard.tsx` | packages/ui | 2 | 2 | reviewed |
| `packages/ui/src/components/ApprovalCenter.tsx` | packages/ui | 3 | 1 | reviewed |
| `packages/ui/src/components/ApprovalModal.tsx` | packages/ui | 2 | 0 | reviewed |
| `packages/ui/src/components/ArtifactViewer.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/AuthPage.tsx` | packages/ui | 3 | 0 | pending |
| `packages/ui/src/components/BugCard.tsx` | packages/ui | 4 | 4 | pending |
| `packages/ui/src/components/CapsuleAnchor.tsx` | packages/ui | 3 | 2 | pending |
| `packages/ui/src/components/ChatSession.tsx` | packages/ui | 2 | 0 | partial-review |
| `packages/ui/src/components/CodeBlock.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/CodeProjection.tsx` | packages/ui | 4 | 1 | pending |
| `packages/ui/src/components/CommandMenu.tsx` | packages/ui | 3 | 0 | pending |
| `packages/ui/src/components/Dashboard.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/DiffViewer.tsx` | packages/ui | 3 | 4 | pending |
| `packages/ui/src/components/GlobalSearchModal.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/GlobalToast.tsx` | packages/ui | 4 | 2 | pending |
| `packages/ui/src/components/InquiryWizardCard.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/KnowledgeBase.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/LeaveRequestForm.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/MCPElicitationDialog.tsx` | packages/ui | 5 | 0 | pending |
| `packages/ui/src/components/MCPServerManager.tsx` | packages/ui | 6 | 1 | pending |
| `packages/ui/src/components/NodeMonitor.tsx` | packages/ui | 1 | 0 | pending |
| `packages/ui/src/components/NodeStatusIndicator.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/PermissionManager.tsx` | packages/ui | 8 | 2 | pending |
| `packages/ui/src/components/PipelineCard.tsx` | packages/ui | 3 | 4 | pending |
| `packages/ui/src/components/PrintConsole.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/ProjectCreateModal.tsx` | packages/ui | 2 | 3 | pending |
| `packages/ui/src/components/Projects.tsx` | packages/ui | 1 | 0 | pending |
| `packages/ui/src/components/Settings.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/Settings/SettingsContext.tsx` | packages/ui | 3 | 9 | pending |
| `packages/ui/src/components/Settings/SettingsDialog.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/Settings/dialogs/AddIntegrationDialog.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/Settings/dialogs/ConfirmDeleteDialog.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/Settings/index.ts` | packages/ui | 0 | 0 | pending |
| `packages/ui/src/components/Settings/tabs/AccountTab.tsx` | packages/ui | 3 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/BillingTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/GeneralTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/InstructionsTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/IntegrationsTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/PermissionsTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/tabs/ProfileTab.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/Settings/types.ts` | packages/ui | 7 | 4 | pending |
| `packages/ui/src/components/SettingsDialog.tsx.bak` | packages/ui | — | 0 | pending |
| `packages/ui/src/components/SettingsModal.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/Sidebar.tsx` | packages/ui | 7 | 0 | pending |
| `packages/ui/src/components/SkillLibrary.tsx` | packages/ui | 7 | 0 | pending |
| `packages/ui/src/components/SkillManager.tsx` | packages/ui | 1 | 0 | pending |
| `packages/ui/src/components/SkillSandbox.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/StatsCard.tsx` | packages/ui | 3 | 1 | pending |
| `packages/ui/src/components/TaskPlan.tsx` | packages/ui | 2 | 4 | pending |
| `packages/ui/src/components/ThinkingList.tsx` | packages/ui | 2 | 3 | pending |
| `packages/ui/src/components/ThinkingPills.tsx` | packages/ui | 4 | 1 | pending |
| `packages/ui/src/components/ToolApprovalDialog.tsx` | packages/ui | 4 | 0 | reviewed |
| `packages/ui/src/components/UIGallery.tsx` | packages/ui | 1 | 0 | pending |
| `packages/ui/src/components/UIRenderer.tsx` | packages/ui | 14 | 1 | reviewed |
| `packages/ui/src/components/UpgradeModal.tsx` | packages/ui | 2 | 0 | pending |
| `packages/ui/src/components/WorkProjection.tsx` | packages/ui | 7 | 0 | pending |
| `packages/ui/src/components/ZenTaoTaskCard.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/button.tsx` | packages/ui | 3 | 1 | pending |
| `packages/ui/src/components/chat/ActiveContext.tsx` | packages/ui | 5 | 1 | pending |
| `packages/ui/src/components/chat/ChatHelpers.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/chat/ChatInput.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/ChatInputLegacy.tsx` | packages/ui | 3 | 0 | pending |
| `packages/ui/src/components/chat/ChatMarkdown.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/chat/ChatMessage.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/ConversationFind.tsx` | packages/ui | 4 | 1 | pending |
| `packages/ui/src/components/chat/ConversationHeader.tsx` | packages/ui | 4 | 1 | pending |
| `packages/ui/src/components/chat/ConversationInvites.tsx` | packages/ui | 5 | 1 | pending |
| `packages/ui/src/components/chat/ConversationThumbnails.tsx` | packages/ui | 5 | 1 | pending |
| `packages/ui/src/components/chat/EmptyState.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/IntegrationsPanel.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/MarkdownConfig.tsx` | packages/ui | 4 | 3 | pending |
| `packages/ui/src/components/chat/SidebarToggleIcon.tsx` | packages/ui | 1 | 2 | pending |
| `packages/ui/src/components/chat/SkillPreviewPanel.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/TokenUsageIndicators.tsx` | packages/ui | 2 | 2 | pending |
| `packages/ui/src/components/chat/ToolAccordion.tsx` | packages/ui | 2 | 1 | pending |
| `packages/ui/src/components/chat/ToolInvocationRenderer.tsx` | packages/ui | 4 | 2 | pending |
| `packages/ui/src/components/chat/extensions/GhostTextExtension.ts` | packages/ui | 1 | 1 | reviewed |
| `packages/ui/src/components/chat/extensions/MentionList.tsx` | packages/ui | 3 | 1 | reviewed |
| `packages/ui/src/components/chat/extensions/SlashCommandExtension.ts` | packages/ui | 1 | 1 | reviewed |
| `packages/ui/src/components/chat/extensions/SlashList.tsx` | packages/ui | 3 | 1 | reviewed |
| `packages/ui/src/components/chat/extensions/mentionSuggestion.tsx` | packages/ui | 1 | 1 | reviewed |
| `packages/ui/src/components/chat/extensions/slashSuggestion.tsx` | packages/ui | 1 | 1 | reviewed |
| `packages/ui/src/components/dialog.tsx` | packages/ui | 10 | 1 | pending |
| `packages/ui/src/components/dropdown-menu.tsx` | packages/ui | 15 | 1 | pending |
| `packages/ui/src/components/input.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/ui/button.tsx` | packages/ui | 3 | 1 | pending |
| `packages/ui/src/components/ui/dialog.tsx` | packages/ui | 10 | 8 | pending |
| `packages/ui/src/components/ui/dropdown-menu.tsx` | packages/ui | 15 | 7 | pending |
| `packages/ui/src/components/ui/input.tsx` | packages/ui | 1 | 1 | pending |
| `packages/ui/src/components/ui/tooltip.tsx` | packages/ui | 4 | 12 | pending |
| `packages/ui/src/contexts/WorkspaceContext.tsx` | packages/ui | 9 | 7 | pending |
| `packages/ui/src/index.ts` | packages/ui | 0 | 0 | pending |
| `packages/ui/src/lib/api-client.ts` | packages/ui | 5 | 32 | pending |
| `packages/ui/src/lib/chat-utils.ts` | packages/ui | 4 | 8 | pending |
| `packages/ui/src/lib/i18n.ts` | packages/ui | 1 | 2 | pending |
| `packages/ui/src/lib/nativeBridge.ts` | packages/ui | 5 | 0 | pending |
| `packages/ui/src/lib/parseUIKit.spec.ts` | packages/ui | 0 | 0 | reviewed |
| `packages/ui/src/lib/parseUIKit.ts` | packages/ui | 2 | 2 | reviewed |
| `packages/ui/src/lib/shiki.ts` | packages/ui | 4 | 2 | pending |
| `packages/ui/src/lib/uiRegistry.tsx` | packages/ui | 7 | 1 | reviewed |
| `packages/ui/src/lib/useChatInput.ts` | packages/ui | 3 | 1 | pending |
| `packages/ui/src/lib/useChatSession.ts` | packages/ui | 2 | 1 | reviewed |
| `packages/ui/src/lib/useConversations.ts` | packages/ui | 3 | 4 | pending |
| `packages/ui/src/lib/useInstalledSkills.ts` | packages/ui | 7 | 4 | pending |
| `packages/ui/src/lib/useProjects.ts` | packages/ui | 7 | 3 | pending |
| `packages/ui/src/lib/useReducedMotion.ts` | packages/ui | 1 | 2 | pending |
| `packages/ui/src/lib/useSidebarPreview.ts` | packages/ui | 1 | 2 | pending |
| `packages/ui/src/lib/useSkillCatalog.ts` | packages/ui | 5 | 1 | pending |
| `packages/ui/src/lib/useVoiceInput.ts` | packages/ui | 6 | 2 | pending |
| `packages/ui/src/lib/utils.ts` | packages/ui | 7 | 56 | pending |
| `packages/ui/src/locales/en.json` | packages/ui | — | 1 | pending |
| `packages/ui/src/locales/zh.json` | packages/ui | — | 1 | pending |
| `packages/ui/src/styles/conversation-find.css` | packages/ui | — | 0 | pending |
| `packages/ui/src/styles/index.css` | packages/ui | — | 0 | pending |
| `packages/ui/src/types/ui-protocol.ts` | packages/ui | 0 | 10 | reviewed |
| `packages/ui/test-transport.ts` | packages/ui | 0 | 0 | pending |
| `packages/ui/tsconfig.json` | packages/ui | — | 0 | pending |
| `pnpm-lock.yaml` | pnpm-lock.yaml | — | 0 | pending |
| `pnpm-workspace.yaml` | pnpm-workspace.yaml | — | 0 | reviewed |
| `products/olo/.gitignore` | products/olo | — | pending |
| `products/olo/AGENTS.md` | products/olo | — | pending |
| `products/olo/CLAUDE.md` | products/olo | — | pending |
| `products/olo/Dockerfile` | products/olo | — | reviewed |
| `products/olo/OLO.xcodeproj/project.pbxproj` | products/olo | — | pending |
| `products/olo/OLO.xcodeproj/project.xcworkspace/contents.xcworkspacedata` | products/olo | — | pending |
| `products/olo/OLO.xcodeproj/xcshareddata/xcschemes/OLO.xcscheme` | products/olo | — | pending |
| `products/olo/OLO.xcodeproj/xcshareddata/xcschemes/OLOWatch.xcscheme` | products/olo | — | pending |
| `products/olo/OLO/App/Components/OLOToast.swift` | products/olo | — | pending |
| `products/olo/OLO/App/Components/PlaceholderPage.swift` | products/olo | — | pending |
| `products/olo/OLO/App/Components/TextInputSheet.swift` | products/olo | — | pending |
| `products/olo/OLO/App/ControlledAgentRuntime.swift` | products/olo | — | reviewed |
| `products/olo/OLO/App/OLOAgentControlPlaneSync.swift` | products/olo | — | pending |
| `products/olo/OLO/App/OLOApp.swift` | products/olo | — | pending |
| `products/olo/OLO/App/OLOCenter.swift` | products/olo | — | pending |
| `products/olo/OLO/App/RootShell.swift` | products/olo | — | reviewed |
| `products/olo/OLO/App/WakePhoneCoordinator.swift` | products/olo | — | pending |
| `products/olo/OLO/App/WakePlannerController.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Agent/AgentRequest.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Core/Agent/AgentRuntime.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Core/Agent/AgentTask.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Core/Agent/AgentUnderstanding.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Agent/ReminderIntent.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Context/ContextProvider.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/ControlPlane/OLOControlPlaneContracts.generated.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Conversation/ConversationTurn.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Memory/MemoryImportance.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Memory/MemoryKind.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Memory/MemoryStore.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/OLO/OLOIdentity.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Tools/PermissionLevel.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Tools/Tool.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Tools/ToolExecution.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Tools/ToolRegistry.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Voice/VoiceService.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Wake/WakeCompanionController.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Wake/WakeLifecycle.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Wake/WakePlan.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Wake/WakeSync.swift` | products/olo | — | pending |
| `products/olo/OLO/Core/Wake/WakeVoiceIntent.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Actions/ActionsView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/AgentActivity/AgentActivityView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/AgentActivity/ReminderConfirmationView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Home/HomeView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Home/OLOEntityView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Memory/MemoryView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Settings/SettingsView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Voice/VoiceView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/Wake/WakePlannerView.swift` | products/olo | — | pending |
| `products/olo/OLO/Features/World/WorldView.swift` | products/olo | — | pending |
| `products/olo/OLO/Persistence/AgentTaskRecord.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Persistence/AgentTaskRepository.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Persistence/MemoryRecord.swift` | products/olo | — | pending |
| `products/olo/OLO/Persistence/OLOModelContainer.swift` | products/olo | — | pending |
| `products/olo/OLO/Resources/Assets.xcassets/AppIcon.appiconset/Contents.json` | products/olo | — | pending |
| `products/olo/OLO/Resources/Assets.xcassets/Contents.json` | products/olo | — | pending |
| `products/olo/OLO/Resources/Info.plist` | products/olo | — | pending |
| `products/olo/OLO/Services/AVVoiceService.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/FoundationModelAgentUnderstanding.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/OLOActionReceiptLedger.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/OLOControlPlaneClient.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Services/ReminderExecutor.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Services/ReminderTool.swift` | products/olo | — | reviewed |
| `products/olo/OLO/Services/WakeAlarmService.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/WakeCalendarService.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/WakeConnectivity.swift` | products/olo | — | pending |
| `products/olo/OLO/Services/WakeRecordStore.swift` | products/olo | — | pending |
| `products/olo/OLOTests/ReminderAgentTests.swift` | products/olo | — | pending |
| `products/olo/OLOTests/VoiceLifecycleTests.swift` | products/olo | — | pending |
| `products/olo/OLOTests/WakePlanTests.swift` | products/olo | — | pending |
| `products/olo/OLOUITests/SR001WakePlannerUITests.swift` | products/olo | — | pending |
| `products/olo/OLOWatch/Assets.xcassets/AppIcon.appiconset/Contents.json` | products/olo | — | pending |
| `products/olo/OLOWatch/Assets.xcassets/Contents.json` | products/olo | — | pending |
| `products/olo/OLOWatch/Info.plist` | products/olo | — | pending |
| `products/olo/OLOWatch/OLOWatchApp.swift` | products/olo | — | pending |
| `products/olo/OLOWatch/WatchHomeView.swift` | products/olo | — | pending |
| `products/olo/OLOWatch/WatchOLOEntity.swift` | products/olo | — | pending |
| `products/olo/OLOWatch/WatchVoiceService.swift` | products/olo | — | pending |
| `products/olo/README.md` | products/olo | — | pending |
| `products/olo/compose.yml` | products/olo | — | reviewed |
| `products/olo/docs/ENGINEERING.md` | products/olo | — | pending |
| `products/olo/docs/HARDWARE_SPEC.md` | products/olo | — | pending |
| `products/olo/docs/README.md` | products/olo | — | pending |
| `products/olo/docs/VISION.md` | products/olo | — | pending |
| `products/olo/docs/architecture/OLO-Target-Architecture-v0.1.md` | products/olo | — | pending |
| `products/olo/docs/assets/hardware/olo-one-generation-1.png` | products/olo | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `products/olo/docs/changes/2026-09-09-before/AGENTS.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-before/docs/README.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-before/docs/product/DECISIONS.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-foundation-update.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-foundation-update.patch` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-prd-v1.0-to-v1.1.diff` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr001-implementation.patch` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-before/docs/README.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-before/docs/interaction/OLO-Ambient-Display.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-before/docs/runtime/OLO-Agent-Runtime.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-before/docs/scenarios/OLO-Scenario-Specification.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-before/docs/scenarios/SR-003-Leaving-Cybercab.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-update.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-09-sr003-update.patch` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-10-industry-convergence-update.md` | products/olo | — | pending |
| `products/olo/docs/changes/2026-09-10-sr001-lifecycle.md` | products/olo | — | pending |
| `products/olo/docs/companion/OLO_Companion_iOS_Validation_PRD.md` | products/olo | — | pending |
| `products/olo/docs/context/OLO-Context-Architecture.md` | products/olo | — | pending |
| `products/olo/docs/context/OLO-Context-Model-v0.2.md` | products/olo | — | pending |
| `products/olo/docs/context/OLO-Context-Model-v0.3-Candidate.md` | products/olo | — | pending |
| `products/olo/docs/engineering/IOS_PHASE2.md` | products/olo | — | pending |
| `products/olo/docs/engineering/IOS_PHASE3.md` | products/olo | — | pending |
| `products/olo/docs/engineering/IOS_PHASE3_1.md` | products/olo | — | pending |
| `products/olo/docs/engineering/IOS_PHASE3_2.md` | products/olo | — | pending |
| `products/olo/docs/engineering/IOS_REFACTOR.md` | products/olo | — | pending |
| `products/olo/docs/engineering/SR-001-IMPLEMENTATION.md` | products/olo | — | pending |
| `products/olo/docs/interaction/OLO-Ambient-Display.md` | products/olo | — | pending |
| `products/olo/docs/product/DECISIONS.md` | products/olo | — | pending |
| `products/olo/docs/product/OLO_Product_PRD_v1.0.md` | products/olo | — | pending |
| `products/olo/docs/product/OLO_Product_PRD_v1.1.md` | products/olo | — | pending |
| `products/olo/docs/product/OLO_Product_PRD_v1.2.md` | products/olo | — | pending |
| `products/olo/docs/prototypes/OLO_One_Clickable_Prototype_v16.html` | products/olo | — | pending |
| `products/olo/docs/research/2026-09-09-foundation-discussion.md` | products/olo | — | pending |
| `products/olo/docs/research/OLO-AI-Device-Industry-Convergence.md` | products/olo | — | pending |
| `products/olo/docs/research/ai-native-hardware-discussion.txt` | products/olo | — | pending |
| `products/olo/docs/runtime/OLO-Agent-Runtime.md` | products/olo | — | pending |
| `products/olo/docs/scenarios/OLO-Scenario-Specification.md` | products/olo | — | pending |
| `products/olo/docs/scenarios/SR-001-Wake-Up-v0.1.md` | products/olo | — | pending |
| `products/olo/docs/scenarios/SR-003-Desktop-Stress-Test-01.md` | products/olo | — | pending |
| `products/olo/docs/scenarios/SR-003-Leaving-Cybercab.md` | products/olo | — | pending |
| `products/olo/evals/README.md` | products/olo | — | pending |
| `products/olo/evals/datasets/v0.1.jsonl` | products/olo | — | pending |
| `products/olo/evals/run.py` | products/olo | — | pending |
| `products/olo/packages/memory/src/olo_memory/__init__.py` | products/olo | — | pending |
| `products/olo/packages/memory/src/olo_memory/policy.py` | products/olo | — | pending |
| `products/olo/packages/model-adapters/src/olo_models/__init__.py` | products/olo | — | pending |
| `products/olo/packages/model-adapters/src/olo_models/contract.py` | products/olo | — | pending |
| `products/olo/packages/permissions/src/olo_permissions/__init__.py` | products/olo | — | pending |
| `products/olo/packages/permissions/src/olo_permissions/engine.py` | products/olo | — | pending |
| `products/olo/packages/permissions/tests/test_permission_engine.py` | products/olo | — | pending |
| `products/olo/project.yml` | products/olo | — | pending |
| `products/olo/pyproject.toml` | products/olo | — | reviewed |
| `products/olo/services/agent-runtime/src/olo_agent/__init__.py` | products/olo | — | reviewed |
| `products/olo/services/agent-runtime/src/olo_agent/runtime.py` | products/olo | — | reviewed |
| `products/olo/services/agent-runtime/tests/test_agent_runtime.py` | products/olo | — | reviewed |
| `products/olo/services/api/migrations/001_initial.sql` | products/olo | — | pending |
| `products/olo/services/api/migrations/002_control_plane.sql` | products/olo | — | pending |
| `products/olo/services/api/src/olo_api/__init__.py` | products/olo | — | pending |
| `products/olo/services/api/src/olo_api/main.py` | products/olo | — | reviewed |
| `products/olo/services/api/src/olo_api/migrations.py` | products/olo | — | pending |
| `products/olo/services/api/src/olo_api/models.py` | products/olo | — | pending |
| `products/olo/services/api/src/olo_api/repository.py` | products/olo | — | pending |
| `products/olo/services/api/tests/conftest.py` | products/olo | — | pending |
| `products/olo/services/api/tests/test_api.py` | products/olo | — | pending |
| `products/olo/services/api/tests/test_contracts.py` | products/olo | — | pending |
| `products/olo/services/api/tests/test_postgres_migration.py` | products/olo | — | pending |
| `products/olo/services/context-engine/src/olo_context/__init__.py` | products/olo | — | pending |
| `products/olo/services/context-engine/src/olo_context/domain.py` | products/olo | — | pending |
| `products/olo/services/context-engine/src/olo_context/service.py` | products/olo | — | pending |
| `products/olo/services/context-engine/tests/test_context_engine.py` | products/olo | — | pending |
| `products/olo/services/tool-gateway/src/olo_tools/__init__.py` | products/olo | — | reviewed |
| `products/olo/services/tool-gateway/src/olo_tools/gateway.py` | products/olo | — | reviewed |
| `products/olo/services/tool-gateway/tests/test_tool_gateway.py` | products/olo | — | reviewed |
| `restored-src/src/QueryEngine.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/Task.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/Tool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/assistant/sessionHistory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bootstrap/state.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeApi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeDebug.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeMain.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeMessaging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgePermissionCallbacks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgePointer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeStatusUtil.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/bridgeUI.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/capacityWake.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/codeSessionApi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/createSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/debugUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/envLessBridgeConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/flushGate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/inboundAttachments.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/inboundMessages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/initReplBridge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/jwtUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/pollConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/pollConfigDefaults.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/remoteBridgeCore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/replBridge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/replBridgeHandle.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/replBridgeTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/sessionIdCompat.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/sessionRunner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/trustedDevice.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/bridge/workSecret.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/CompanionSprite.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/companion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/sprites.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/buddy/useBuddyNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/exit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/agents.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/auth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/autoMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/mcp.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/plugins.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/handlers/util.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/ndjsonSafeStringify.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/print.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/remoteIO.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/structuredIO.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/HybridTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/SSETransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/SerialBatchEventUploader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/WebSocketTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/WorkerStateUploader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/ccrClient.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/transports/transportUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cli/update.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/add-dir/add-dir.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/add-dir/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/add-dir/validation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/advisor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/agents/agents.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/agents/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/ant-trace/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/autofix-pr/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/backfill-sessions/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/branch/branch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/branch/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/break-cache/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/bridge-kick.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/bridge/bridge.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/bridge/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/brief.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/btw/btw.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/btw/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/bughunter/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/chrome/chrome.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/chrome/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/clear/caches.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/clear/clear.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/clear/conversation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/clear/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/color/color.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/color/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/commit-push-pr.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/commit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/compact/compact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/compact/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/config/config.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/config/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/context/context-noninteractive.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/context/context.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/context/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/copy/copy.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/copy/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/cost/cost.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/cost/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/createMovedToPluginCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/ctx_viz/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/debug-tool-call/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/desktop/desktop.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/desktop/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/diff/diff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/diff/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/doctor/doctor.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/doctor/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/effort/effort.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/effort/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/env/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/exit/exit.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/exit/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/export/export.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/export/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/extra-usage/extra-usage-core.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/extra-usage/extra-usage-noninteractive.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/extra-usage/extra-usage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/extra-usage/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/fast/fast.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/fast/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/feedback/feedback.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/feedback/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/files/files.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/files/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/good-claude/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/heapdump/heapdump.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/heapdump/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/help/help.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/help/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/hooks/hooks.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/hooks/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/ide/ide.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/ide/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/init-verifiers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/init.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/insights.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/ApiKeyStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/CheckExistingSecretStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/CheckGitHubStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/ChooseRepoStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/CreatingStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/ErrorStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/ExistingWorkflowStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/InstallAppStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/OAuthFlowStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/SuccessStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/WarningsStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/install-github-app.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-github-app/setupGitHubActions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-slack-app/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install-slack-app/install-slack-app.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/install.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/issue/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/keybindings/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/keybindings/keybindings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/login/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/login/login.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/logout/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/logout/logout.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mcp/addCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mcp/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mcp/mcp.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mcp/xaaIdpCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/memory/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/memory/memory.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mobile/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mobile/mobile.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/mock-limits/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/model/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/model/model.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/oauth-refresh/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/onboarding/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/output-style/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/output-style/output-style.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/passes/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/passes/passes.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/perf-issue/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/permissions/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/permissions/permissions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plan/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plan/plan.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/AddMarketplace.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/BrowseMarketplace.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/DiscoverPlugins.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/ManageMarketplaces.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/ManagePlugins.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/PluginErrors.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/PluginOptionsDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/PluginOptionsFlow.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/PluginSettings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/PluginTrustWarning.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/UnifiedInstalledCell.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/ValidatePlugin.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/index.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/parseArgs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/plugin.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/pluginDetailsHelpers.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/plugin/usePagination.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/pr_comments/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/privacy-settings/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/privacy-settings/privacy-settings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rate-limit-options/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rate-limit-options/rate-limit-options.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/release-notes/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/release-notes/release-notes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/reload-plugins/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/reload-plugins/reload-plugins.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/remote-env/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/remote-env/remote-env.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/remote-setup/api.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/remote-setup/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/remote-setup/remote-setup.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rename/generateSessionName.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rename/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rename/rename.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/reset-limits/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/resume/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/resume/resume.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/review.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/review/UltrareviewOverageDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/review/reviewRemote.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/review/ultrareviewCommand.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/review/ultrareviewEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rewind/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/rewind/rewind.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/sandbox-toggle/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/sandbox-toggle/sandbox-toggle.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/security-review.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/session/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/session/session.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/share/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/skills/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/skills/skills.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/stats/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/stats/stats.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/status/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/status/status.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/statusline.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/stickers/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/stickers/stickers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/summary/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/tag/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/tag/tag.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/tasks/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/tasks/tasks.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/teleport/index.js` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/terminalSetup/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/terminalSetup/terminalSetup.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/theme/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/theme/theme.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/thinkback-play/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/thinkback-play/thinkback-play.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/thinkback/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/thinkback/thinkback.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/ultraplan.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/upgrade/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/upgrade/upgrade.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/usage/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/usage/usage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/version.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/vim/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/vim/vim.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/voice/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/commands/voice/voice.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/AgentProgressLine.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/App.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ApproveApiKey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/AutoModeOptInDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/AutoUpdater.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/AutoUpdaterWrapper.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/AwsAuthStatusBox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/BaseTextInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/BashModeProgress.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/BridgeDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/BypassPermissionsModeDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ChannelDowngradeDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ClaudeCodeHint/PluginHintMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ClaudeInChromeOnboarding.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ClaudeMdExternalIncludesDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ClickableImageRef.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CompactSummary.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ConfigurableShortcutHint.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ConsoleOAuthFlow.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ContextSuggestions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ContextVisualization.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CoordinatorAgentStatus.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CostThresholdDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CtrlOToExpand.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/SelectMulti.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/option-map.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/select-input-option.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/select-option.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/select.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/use-multi-select-state.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/use-select-input.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/use-select-navigation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/CustomSelect/use-select-state.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/DesktopHandoff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/DesktopUpsell/DesktopUpsellStartup.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/DevBar.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/DevChannelsDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/DiagnosticsDisplay.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/EffortCallout.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/EffortIndicator.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ExitFlow.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ExportDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FallbackToolUseErrorMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FallbackToolUseRejectedMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FastIcon.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Feedback.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/FeedbackSurvey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/FeedbackSurveyView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/TranscriptSharePrompt.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/submitTranscriptShare.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/useDebouncedDigitInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/useFeedbackSurvey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/useMemorySurvey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/usePostCompactSurvey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FeedbackSurvey/useSurveyState.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FileEditToolDiff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FileEditToolUpdatedMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FileEditToolUseRejectedMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FilePathLink.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/FullscreenLayout.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/GlobalSearchDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HelpV2/Commands.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HelpV2/General.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HelpV2/HelpV2.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HighlightedCode.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HighlightedCode/Fallback.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/HistorySearchDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/IdeAutoConnectDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/IdeOnboardingDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/IdeStatusIndicator.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/IdleReturnDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/InterruptedByUser.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/InvalidConfigDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/InvalidSettingsDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/KeybindingWarnings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LanguagePicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogSelector.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/AnimatedAsterisk.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/AnimatedClawd.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/ChannelsNotice.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/Clawd.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/CondensedLogo.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/EmergencyTip.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/Feed.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/FeedColumn.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/GuestPassesUpsell.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/LogoV2.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/Opus1mMergeNotice.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/OverageCreditUpsell.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/VoiceModeNotice.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/WelcomeV2.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LogoV2/feedConfigs.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/LspRecommendation/LspRecommendationMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MCPServerApprovalDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MCPServerDesktopImportDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MCPServerDialogCopy.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MCPServerMultiselectDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ManagedSettingsSecurityDialog/ManagedSettingsSecurityDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ManagedSettingsSecurityDialog/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Markdown.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MarkdownTable.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MemoryUsageIndicator.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Message.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MessageModel.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MessageResponse.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MessageRow.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MessageSelector.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/MessageTimestamp.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Messages.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ModelPicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/NativeAutoUpdater.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/NotebookEditToolUseRejectedMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/OffscreenFreeze.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Onboarding.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/OutputStylePicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PackageManagerAutoUpdater.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Passes/Passes.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PrBadge.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PressEnterToContinue.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/HistorySearchInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/IssueFlagBanner.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/Notifications.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputFooter.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputFooterLeftSide.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputFooterSuggestions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputHelpMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputModeIndicator.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputQueuedCommands.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/PromptInputStashNotice.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/SandboxPromptFooterHint.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/ShimmeredInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/VoiceIndicator.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/inputModes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/inputPaste.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/useMaybeTruncateInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/usePromptInputPlaceholder.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/useShowFastIconHint.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/useSwarmBanner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/PromptInput/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/QuickOpenDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/RemoteCallout.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/RemoteEnvironmentDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ResumeTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SandboxViolationExpandedView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ScrollKeybindingHandler.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SearchBox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SentryErrorBoundary.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SessionBackgroundHint.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SessionPreview.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Settings/Config.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Settings/Settings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Settings/Status.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Settings/Usage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ShowInIDEPrompt.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/SkillImprovementSurvey.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/FlashingChar.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/GlimmerMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/ShimmerChar.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/SpinnerAnimationRow.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/SpinnerGlyph.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/TeammateSpinnerLine.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/TeammateSpinnerTree.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/teammateSelectHint.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/useShimmerAnimation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/useStalledAnimation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Spinner/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/Stats.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StatusLine.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StatusNotices.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StructuredDiff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StructuredDiff/Fallback.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StructuredDiff/colorDiff.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/StructuredDiffList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TagTabs.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TaskListV2.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeammateViewHeader.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeleportError.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeleportProgress.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeleportRepoMismatchDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeleportResumeWrapper.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TeleportStash.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TextInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ThemePicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ThinkingToggle.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TokenWarning.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ToolUseLoader.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TrustDialog/TrustDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/TrustDialog/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ValidationErrorsList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/VimTextInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/VirtualMessageList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/WorkflowMultiselectDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/WorktreeExitDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/AgentDetail.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/AgentEditor.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/AgentNavigationFooter.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/AgentsList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/AgentsMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/ColorPicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/ModelSelector.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/ToolSelector.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/agentFileUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/generateAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/CreateAgentWizard.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/ColorStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/ConfirmStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/ConfirmStepWrapper.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/DescriptionStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/GenerateStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/LocationStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/MemoryStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/MethodStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/ModelStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/PromptStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/ToolsStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/new-agent-creation/wizard-steps/TypeStep.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/agents/validateAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Byline.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Dialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Divider.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/FuzzyPicker.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/KeyboardShortcutHint.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/ListItem.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/LoadingState.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Pane.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/ProgressBar.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Ratchet.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/StatusIcon.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/Tabs.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/ThemeProvider.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/ThemedBox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/ThemedText.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/design-system/color.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/diff/DiffDetailView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/diff/DiffDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/diff/DiffFileList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/grove/Grove.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/HooksConfigMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/PromptDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/SelectEventMode.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/SelectHookMode.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/SelectMatcherMode.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/hooks/ViewHookMode.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/CapabilitiesSection.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/ElicitationDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPAgentServerMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPListPanel.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPReconnect.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPRemoteServerMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPSettings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPStdioServerMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPToolDetailView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/MCPToolListView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/McpParsingWarnings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/mcp/utils/reconnectHelpers.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/memory/MemoryFileSelector.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/memory/MemoryUpdateNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messageActions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AdvisorMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AssistantRedactedThinkingMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AssistantTextMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AssistantThinkingMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AssistantToolUseMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/AttachmentMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/CollapsedReadSearchContent.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/CompactBoundaryMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/GroupedToolUseContent.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/HighlightedThinkingText.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/HookProgressMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/PlanApprovalMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/RateLimitMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/ShutdownMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/SystemAPIErrorMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/SystemTextMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/TaskAssignmentMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserAgentNotificationMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserBashInputMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserBashOutputMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserChannelMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserCommandMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserImageMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserLocalCommandOutputMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserMemoryInputMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserPlanMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserPromptMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserResourceUpdateMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserTeammateMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserTextMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/RejectedPlanMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/RejectedToolUseMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/UserToolCanceledMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/UserToolErrorMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/UserToolRejectMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/UserToolResultMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/UserToolSuccessMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/UserToolResultMessage/utils.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/nullRenderingAttachments.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/teamMemCollapsed.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/messages/teamMemSaved.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/AskUserQuestionPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/PreviewBox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/PreviewQuestionView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/QuestionNavigationBar.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/QuestionView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/SubmitQuestionsView.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/AskUserQuestionPermissionRequest/use-multiple-choice-state.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/BashPermissionRequest/BashPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/BashPermissionRequest/bashToolUseOptions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/ComputerUseApproval/ComputerUseApproval.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/EnterPlanModePermissionRequest/EnterPlanModePermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/ExitPlanModePermissionRequest/ExitPlanModePermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FallbackPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FileEditPermissionRequest/FileEditPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilePermissionDialog/FilePermissionDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilePermissionDialog/ideDiffConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilePermissionDialog/permissionOptions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilePermissionDialog/useFilePermissionDialog.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilePermissionDialog/usePermissionHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FileWritePermissionRequest/FileWritePermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FileWritePermissionRequest/FileWriteToolDiff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/FilesystemPermissionRequest/FilesystemPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/NotebookEditPermissionRequest/NotebookEditPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/NotebookEditPermissionRequest/NotebookEditToolDiff.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionDecisionDebugInfo.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionExplanation.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionPrompt.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionRequestTitle.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PermissionRuleExplanation.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PowerShellPermissionRequest/PowerShellPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/PowerShellPermissionRequest/powershellToolUseOptions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/SandboxPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/SedEditPermissionRequest/SedEditPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/SkillPermissionRequest/SkillPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/WebFetchPermissionRequest/WebFetchPermissionRequest.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/WorkerBadge.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/WorkerPendingPermission.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/hooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/AddPermissionRules.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/AddWorkspaceDirectory.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/PermissionRuleDescription.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/PermissionRuleInput.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/PermissionRuleList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/RecentDenialsTab.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/RemoveWorkspaceDirectory.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/rules/WorkspaceTab.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/shellPermissionHelpers.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/useShellPermissionFeedback.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/permissions/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/sandbox/SandboxConfigTab.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/sandbox/SandboxDependenciesTab.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/sandbox/SandboxDoctorSection.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/sandbox/SandboxOverridesTab.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/sandbox/SandboxSettings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/shell/ExpandShellOutputContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/shell/OutputLine.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/shell/ShellProgressMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/shell/ShellTimeDisplay.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/skills/SkillsMenu.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/AsyncAgentDetailDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/BackgroundTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/BackgroundTaskStatus.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/BackgroundTasksDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/DreamDetailDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/InProcessTeammateDetailDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/RemoteSessionDetailDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/RemoteSessionProgress.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/ShellDetailDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/ShellProgress.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/renderToolActivity.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/tasks/taskStatusUtils.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/teams/TeamStatus.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/teams/TeamsDialog.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ui/OrderedList.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ui/OrderedListItem.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/ui/TreeSelect.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/wizard/WizardDialogLayout.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/wizard/WizardNavigationFooter.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/wizard/WizardProvider.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/wizard/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/components/wizard/useWizard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/apiLimits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/betas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/common.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/cyberRiskInstruction.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/errorIds.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/figures.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/files.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/github-app.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/keys.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/messages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/oauth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/outputStyles.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/product.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/prompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/spinnerVerbs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/system.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/systemPromptSections.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/toolLimits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/tools.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/turnCompletionVerbs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/constants/xml.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/QueuedMessageContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/fpsMetrics.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/mailbox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/modalContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/notifications.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/overlayContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/promptOverlayContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/stats.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/context/voice.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/coordinator/coordinatorMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/cost-tracker.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/costHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/dialogLaunchers.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/agentSdkTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/cli.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/init.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/mcp.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/sandboxTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/sdk/controlSchemas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/sdk/coreSchemas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/entrypoints/sdk/coreTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/history.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/fileSuggestions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useAutoModeUnavailableNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useCanSwitchToExistingSubscription.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useDeprecationWarningNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useFastModeNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useIDEStatusIndicator.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useInstallMessages.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useLspInitializationNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useMcpConnectivityStatus.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useModelMigrationNotifications.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useNpmDeprecationNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/usePluginAutoupdateNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/usePluginInstallationStatus.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useRateLimitWarningNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useSettingsErrors.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useStartupNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/notifs/useTeammateShutdownNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/renderPlaceholder.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/toolPermission/PermissionContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/toolPermission/handlers/coordinatorHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/toolPermission/handlers/interactiveHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/toolPermission/handlers/swarmWorkerHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/toolPermission/permissionLogging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/unifiedSuggestions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useAfterFirstRender.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useApiKeyVerification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useArrowKeyHistory.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useAssistantHistory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useAwaySummary.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useBackgroundTaskNavigation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useBlink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useCanUseTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useCancelRequest.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useChromeExtensionNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useClaudeCodeHintRecommendation.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useClipboardImageHint.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useCommandKeybindings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useCommandQueue.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useCopyOnSelect.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDeferredHookMessages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDiffData.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDiffInIDE.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDirectConnect.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDoublePress.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useDynamicConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useElapsedTime.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useExitOnCtrlCD.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useExitOnCtrlCDWithKeybindings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useFileHistorySnapshotInit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useGlobalKeybindings.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useHistorySearch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIDEIntegration.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIdeAtMentioned.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIdeConnectionStatus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIdeLogging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIdeSelection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useInboxPoller.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useInputBuffer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useIssueFlagBanner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useLogMessages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useLspPluginRecommendation.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMailboxBridge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMainLoopModel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useManagePlugins.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMemoryUsage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMergedClients.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMergedCommands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMergedTools.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useMinDisplayTime.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useNotifyAfterTimeout.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useOfficialMarketplaceNotification.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/usePasteHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/usePluginRecommendationBase.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/usePrStatus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/usePromptSuggestion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/usePromptsFromClaudeInChrome.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useQueueProcessor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useRemoteSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useReplBridge.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSSHSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useScheduledTasks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSearchInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSessionBackgrounding.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSettingsChange.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSkillImprovementSurvey.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSkillsChange.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSwarmInitialization.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useSwarmPermissionPoller.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTaskListWatcher.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTasksV2.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTeammateViewAutoExit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTeleportResume.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTerminalSize.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTextInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTimeout.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTurnDiffs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useTypeahead.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useUpdateNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useVimInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useVirtualScroll.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useVoice.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useVoiceEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/hooks/useVoiceIntegration.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/Ansi.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/bidi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/clearTerminal.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/colorize.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/AlternateScreen.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/App.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/AppContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Box.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Button.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/ClockContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/CursorDeclarationContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/ErrorOverview.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Link.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Newline.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/NoSelect.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/RawAnsi.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/ScrollBox.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Spacer.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/StdinContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/TerminalFocusContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/TerminalSizeContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/components/Text.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/dom.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/click-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/dispatcher.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/emitter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/event-handlers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/focus-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/input-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/keyboard-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/terminal-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/events/terminal-focus-event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/focus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/frame.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/get-max-width.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hit-test.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-animation-frame.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-app.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-declared-cursor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-input.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-interval.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-search-highlight.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-selection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-stdin.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-tab-status.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-terminal-focus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-terminal-title.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/hooks/use-terminal-viewport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/ink.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/instances.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/layout/engine.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/layout/geometry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/layout/node.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/layout/yoga.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/line-width-cache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/log-update.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/measure-element.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/measure-text.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/node-cache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/optimizer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/output.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/parse-keypress.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/reconciler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/render-border.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/render-node-to-output.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/render-to-screen.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/renderer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/root.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/screen.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/searchHighlight.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/selection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/squash-text-nodes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/stringWidth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/styles.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/supports-hyperlinks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/tabstops.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/terminal-focus-state.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/terminal-querier.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/terminal.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/ansi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/csi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/dec.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/esc.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/osc.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/parser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/sgr.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/tokenize.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/termio/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/useTerminalNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/warn.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/widest-line.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/wrap-text.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/ink/wrapAnsi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/interactiveHelpers.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/KeybindingContext.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/KeybindingProviderSetup.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/defaultBindings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/loadUserBindings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/match.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/parser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/reservedShortcuts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/resolver.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/schema.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/shortcutFormat.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/template.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/useKeybinding.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/useShortcutDisplay.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/keybindings/validate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/main.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/findRelevantMemories.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/memdir.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/memoryAge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/memoryScan.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/memoryTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/paths.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/teamMemPaths.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/memdir/teamMemPrompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateAutoUpdatesToSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateBypassPermissionsAcceptedToSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateEnableAllProjectMcpServersToSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateFennecToOpus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateLegacyOpusToCurrent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateOpusToOpus1m.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateReplBridgeEnabledToRemoteControlAtStartup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateSonnet1mToSonnet45.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/migrateSonnet45ToSonnet46.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/resetAutoModeOptInForDefaultOffer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/migrations/resetProToOpusDefault.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/moreright/useMoreRight.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/native-ts/color-diff/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/native-ts/file-index/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/native-ts/yoga-layout/enums.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/native-ts/yoga-layout/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/outputStyles/loadOutputStylesDir.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/plugins/builtinPlugins.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/plugins/bundled/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/projectOnboardingState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/query.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/query/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/query/deps.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/query/stopHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/query/tokenBudget.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/remote/RemoteSessionManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/remote/SessionsWebSocket.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/remote/remotePermissionBridge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/remote/sdkMessageAdapter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/replLauncher.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/schemas/hooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/screens/Doctor.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/screens/REPL.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/screens/ResumeConversation.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/server/createDirectConnectSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/server/directConnectManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/server/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/AgentSummary/agentSummary.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/MagicDocs/magicDocs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/MagicDocs/prompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/PromptSuggestion/promptSuggestion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/PromptSuggestion/speculation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/SessionMemory/prompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/SessionMemory/sessionMemory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/SessionMemory/sessionMemoryUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/datadog.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/firstPartyEventLogger.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/firstPartyEventLoggingExporter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/growthbook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/metadata.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/sink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/analytics/sinkKillswitch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/adminRequests.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/bootstrap.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/claude.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/client.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/dumpPrompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/emptyUsage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/errorUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/errors.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/filesApi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/firstTokenDate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/grove.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/logging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/metricsOptOut.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/overageCreditGrant.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/promptCacheBreakDetection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/referral.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/sessionIngress.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/ultrareviewQuota.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/usage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/api/withRetry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/autoDream/autoDream.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/autoDream/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/autoDream/consolidationLock.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/autoDream/consolidationPrompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/awaySummary.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/claudeAiLimits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/claudeAiLimitsHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/apiMicrocompact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/autoCompact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/compact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/compactWarningHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/compactWarningState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/grouping.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/microCompact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/postCompactCleanup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/sessionMemoryCompact.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/compact/timeBasedMCConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/diagnosticTracking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/extractMemories/extractMemories.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/extractMemories/prompts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/internalLogging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/LSPClient.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/LSPDiagnosticRegistry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/LSPServerInstance.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/LSPServerManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/manager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/lsp/passiveFeedback.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/InProcessTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/MCPConnectionManager.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/SdkControlTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/auth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/channelAllowlist.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/channelNotification.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/channelPermissions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/claudeai.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/client.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/elicitationHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/envExpansion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/headersHelper.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/mcpStringUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/normalization.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/oauthPort.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/officialRegistry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/useManageMCPConnections.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/vscodeSdkMcp.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/xaa.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcp/xaaIdpLogin.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mcpServerApproval.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/mockRateLimits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/notifier.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/oauth/auth-code-listener.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/oauth/client.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/oauth/crypto.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/oauth/getOauthProfile.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/oauth/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/plugins/PluginInstallationManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/plugins/pluginCliCommands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/plugins/pluginOperations.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/policyLimits/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/policyLimits/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/preventSleep.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/rateLimitMessages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/rateLimitMocking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/remoteManagedSettings/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/remoteManagedSettings/securityCheck.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/remoteManagedSettings/syncCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/remoteManagedSettings/syncCacheState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/remoteManagedSettings/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/settingsSync/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/settingsSync/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/teamMemorySync/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/teamMemorySync/secretScanner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/teamMemorySync/teamMemSecretGuard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/teamMemorySync/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/teamMemorySync/watcher.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tips/tipHistory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tips/tipRegistry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tips/tipScheduler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tokenEstimation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/toolUseSummary/toolUseSummaryGenerator.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tools/StreamingToolExecutor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tools/toolExecution.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tools/toolHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/tools/toolOrchestration.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/vcr.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/voice.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/voiceKeyterms.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/services/voiceStreamSTT.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/setup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/batch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/claudeApi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/claudeApiContent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/claudeInChrome.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/debug.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/keybindings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/loop.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/loremIpsum.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/remember.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/scheduleRemoteAgents.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/simplify.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/skillify.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/stuck.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/updateConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/verify.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundled/verifyContent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/bundledSkills.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/loadSkillsDir.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/skills/mcpSkillBuilders.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/AppState.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/AppStateStore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/onChangeAppState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/selectors.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/store.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/state/teammateViewHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/DreamTask/DreamTask.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/InProcessTeammateTask/InProcessTeammateTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/InProcessTeammateTask/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/LocalAgentTask/LocalAgentTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/LocalMainSessionTask.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/LocalShellTask/LocalShellTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/LocalShellTask/guards.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/LocalShellTask/killShellTasks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/RemoteAgentTask/RemoteAgentTask.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/pillLabel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/stopTask.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tasks/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/AgentTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/agentColorManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/agentDisplay.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/agentMemory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/agentMemorySnapshot.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/agentToolUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/claudeCodeGuideAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/exploreAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/generalPurposeAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/planAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/statuslineSetup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/built-in/verificationAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/builtInAgents.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/forkSubagent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/loadAgentsDir.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/resumeAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AgentTool/runAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AskUserQuestionTool/AskUserQuestionTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/AskUserQuestionTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/BashTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/BashToolResultMessage.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/bashCommandHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/bashPermissions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/bashSecurity.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/commandSemantics.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/commentLabel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/destructiveCommandWarning.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/modeValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/pathValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/readOnlyValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/sedEditParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/sedValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/shouldUseSandbox.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/toolName.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BashTool/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BriefTool/BriefTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BriefTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BriefTool/attachments.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BriefTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/BriefTool/upload.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ConfigTool/ConfigTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ConfigTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ConfigTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ConfigTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ConfigTool/supportedSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterPlanModeTool/EnterPlanModeTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterPlanModeTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterPlanModeTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterPlanModeTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterWorktreeTool/EnterWorktreeTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterWorktreeTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterWorktreeTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/EnterWorktreeTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitPlanModeTool/ExitPlanModeV2Tool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitPlanModeTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitPlanModeTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitPlanModeTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitWorktreeTool/ExitWorktreeTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitWorktreeTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitWorktreeTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ExitWorktreeTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/FileEditTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileEditTool/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileReadTool/FileReadTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileReadTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileReadTool/imageProcessor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileReadTool/limits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileReadTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileWriteTool/FileWriteTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileWriteTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/FileWriteTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GlobTool/GlobTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GlobTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GlobTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GrepTool/GrepTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GrepTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/GrepTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/LSPTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/formatters.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/schemas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/LSPTool/symbolContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ListMcpResourcesTool/ListMcpResourcesTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ListMcpResourcesTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ListMcpResourcesTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/MCPTool/MCPTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/MCPTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/MCPTool/classifyForCollapse.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/MCPTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/McpAuthTool/McpAuthTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/NotebookEditTool/NotebookEditTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/NotebookEditTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/NotebookEditTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/NotebookEditTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/PowerShellTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/clmTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/commandSemantics.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/commonParameters.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/destructiveCommandWarning.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/gitSafety.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/modeValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/pathValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/powershellPermissions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/powershellSecurity.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/readOnlyValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/PowerShellTool/toolName.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/REPLTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/REPLTool/primitiveTools.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ReadMcpResourceTool/ReadMcpResourceTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ReadMcpResourceTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ReadMcpResourceTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/RemoteTriggerTool/RemoteTriggerTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/RemoteTriggerTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/RemoteTriggerTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ScheduleCronTool/CronCreateTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ScheduleCronTool/CronDeleteTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ScheduleCronTool/CronListTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ScheduleCronTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ScheduleCronTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SendMessageTool/SendMessageTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SendMessageTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SendMessageTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SendMessageTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SkillTool/SkillTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SkillTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SkillTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SkillTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SleepTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/SyntheticOutputTool/SyntheticOutputTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskCreateTool/TaskCreateTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskCreateTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskCreateTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskGetTool/TaskGetTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskGetTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskGetTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskListTool/TaskListTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskListTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskListTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskOutputTool/TaskOutputTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskOutputTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskStopTool/TaskStopTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskStopTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskStopTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskUpdateTool/TaskUpdateTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskUpdateTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TaskUpdateTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamCreateTool/TeamCreateTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamCreateTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamCreateTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamCreateTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamDeleteTool/TeamDeleteTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamDeleteTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamDeleteTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TeamDeleteTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TodoWriteTool/TodoWriteTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TodoWriteTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/TodoWriteTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ToolSearchTool/ToolSearchTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ToolSearchTool/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/ToolSearchTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebFetchTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebFetchTool/WebFetchTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebFetchTool/preapproved.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebFetchTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebFetchTool/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebSearchTool/UI.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebSearchTool/WebSearchTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/WebSearchTool/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/shared/gitOperationTracking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/shared/spawnMultiAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/testing/TestingPermissionTool.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/tools/utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/command.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/generated/events_mono/claude_code/v1/claude_code_internal_event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/generated/events_mono/common/v1/auth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/generated/events_mono/growthbook/v1/growthbook_experiment_event.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/generated/google/protobuf/timestamp.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/hooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/ids.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/logs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/permissions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/plugin.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/types/textInputTypes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/upstreamproxy/relay.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/upstreamproxy/upstreamproxy.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/CircularBuffer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/Cursor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/QueryGuard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/Shell.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ShellCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/abortController.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/activityManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/advisor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/agentContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/agentId.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/agentSwarmsEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/agenticSessionSearch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/analyzeContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ansiToPng.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ansiToSvg.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/api.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/apiPreconnect.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/appleTerminalBackup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/argumentSubstitution.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/array.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/asciicast.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/attachments.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/attribution.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/auth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/authFileDescriptor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/authPortable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/autoModeDenials.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/autoRunIssue.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/autoUpdater.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/aws.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/awsAuthStatusManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/background/remote/preconditions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/background/remote/remoteSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/backgroundHousekeeping.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/ParsedCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/ShellSnapshot.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/ast.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/bashParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/bashPipeCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/commands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/heredoc.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/parser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/prefix.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/registry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/shellCompletion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/shellPrefix.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/shellQuote.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/shellQuoting.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/alias.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/nohup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/pyright.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/sleep.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/srun.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/time.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/specs/timeout.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bash/treeSitterAnalysis.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/betas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/billing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/binaryCheck.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/browser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bufferedWriter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/bundledMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/caCerts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/caCertsConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cachePaths.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/classifierApprovals.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/classifierApprovalsHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeCodeHints.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeDesktop.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/chromeNativeHost.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/common.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/mcpServer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/prompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/setup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/setupPortable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudeInChrome/toolRendering.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/claudemd.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cleanup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cleanupRegistry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cliArgs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cliHighlight.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/codeIndexing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/collapseBackgroundBashNotifications.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/collapseHookSummaries.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/collapseReadSearch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/collapseTeammateShutdowns.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/combinedAbortSignal.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/commandLifecycle.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/commitAttribution.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/completionCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/appNames.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/cleanup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/common.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/computerUseLock.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/drainRunLoop.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/escHotkey.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/executor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/gates.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/hostAdapter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/inputLoader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/mcpServer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/setup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/swiftLoader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/toolRendering.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/computerUse/wrapper.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/concurrentSessions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/config.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/configConstants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/contentArray.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/context.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/contextAnalysis.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/contextSuggestions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/controlMessageCompat.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/conversationRecovery.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cron.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cronJitterConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cronScheduler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cronTasks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cronTasksLock.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/crossProjectResume.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/crypto.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/cwd.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/debug.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/debugFilter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/banner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/parseDeepLink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/protocolHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/registerProtocol.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/terminalLauncher.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/deepLink/terminalPreference.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/desktopDeepLink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/detectRepository.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/diagLogs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/diff.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/directMemberMessage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/displayTags.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/doctorContextWarnings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/doctorDiagnostic.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/dxt/helpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/dxt/zip.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/earlyInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/editor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/effort.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/embeddedTools.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/env.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/envDynamic.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/envUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/envValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/errorLogSink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/errors.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/exampleCommands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/execFileNoThrow.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/execFileNoThrowPortable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/execSyncWrapper.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/exportRenderer.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/extraUsage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fastMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/file.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fileHistory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fileOperationAnalytics.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/filePersistence/filePersistence.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/filePersistence/outputsScanner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fileRead.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fileReadCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fileStateCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/findExecutable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fingerprint.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/forkedAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/format.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/formatBriefTimestamp.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fpsTracker.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/frontmatterParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fsOperations.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/fullscreen.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/generatedFiles.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/generators.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/genericProcessUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/getWorktreePaths.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/getWorktreePathsPortable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ghPrStatus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/git.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/git/gitConfigParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/git/gitFilesystem.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/git/gitignore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/gitDiff.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/gitSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/github/ghAuthStatus.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/githubRepoPathMapping.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/glob.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/gracefulShutdown.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/groupToolUses.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/handlePromptSubmit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hash.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/headlessProfiler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/heapDumpService.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/heatmap.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/highlightMatch.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/AsyncHookRegistry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/apiQueryHookHelper.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/execAgentHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/execHttpHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/execPromptHook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/fileChangedWatcher.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/hookEvents.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/hookHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/hooksConfigManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/hooksConfigSnapshot.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/hooksSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/postSamplingHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/registerFrontmatterHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/registerSkillHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/sessionHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/skillImprovement.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hooks/ssrfGuard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/horizontalScroll.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/http.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/hyperlink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/iTermBackup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ide.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/idePathConversion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/idleTimeout.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/imagePaste.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/imageResizer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/imageStore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/imageValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/immediateCommand.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/inProcessTeammateHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ink.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/intl.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/jetbrains.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/json.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/jsonRead.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/keyboardShortcuts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/lazySchema.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/listSessionsImpl.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/localInstaller.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/lockfile.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/log.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/logoV2Utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mailbox.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/managedEnv.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/managedEnvConstants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/markdown.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/markdownConfigLoader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcp/dateTimeParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcp/elicitationValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcpInstructionsDelta.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcpOutputStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcpValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mcpWebSocketTransport.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/memoize.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/memory/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/memory/versions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/memoryFileDetection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/messagePredicates.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/messageQueueManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/messages.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/messages/mappers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/messages/systemInit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/agent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/aliases.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/antModels.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/bedrock.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/check1mAccess.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/configs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/contextWindowUpgradeCheck.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/deprecation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/model.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/modelAllowlist.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/modelCapabilities.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/modelOptions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/modelStrings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/modelSupportOverrides.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/providers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/model/validateModel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/modelCost.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/modifiers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/mtls.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/nativeInstaller/download.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/nativeInstaller/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/nativeInstaller/installer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/nativeInstaller/packageManagers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/nativeInstaller/pidLock.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/notebook.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/objectGroupBy.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/pasteStore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/path.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/pdf.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/pdfUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/peerAddress.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionPromptToolResultSchema.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionResult.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionRule.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionUpdate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/PermissionUpdateSchema.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/autoModeState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/bashClassifier.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/bypassPermissionsKillswitch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/classifierDecision.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/classifierShared.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/dangerousPatterns.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/denialTracking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/filesystem.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/getNextPermissionMode.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/pathValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/permissionExplainer.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/permissionRuleParser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/permissionSetup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/permissions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/permissionsLoader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/shadowedRuleDetection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/shellRuleMatching.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/permissions/yoloClassifier.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/planModeV2.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plans.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/platform.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/addDirPluginSettings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/cacheUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/dependencyResolver.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/fetchTelemetry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/gitAvailability.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/headlessPluginInstall.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/hintRecommendation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/installCounts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/installedPluginsManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/loadPluginAgents.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/loadPluginCommands.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/loadPluginHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/loadPluginOutputStyles.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/lspPluginIntegration.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/lspRecommendation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/managedPlugins.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/marketplaceHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/marketplaceManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/mcpPluginIntegration.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/mcpbHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/officialMarketplace.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/officialMarketplaceGcs.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/officialMarketplaceStartupCheck.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/orphanedPluginFilter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/parseMarketplaceInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/performStartupChecks.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginAutoupdate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginBlocklist.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginDirectories.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginFlagging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginIdentifier.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginInstallationHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginLoader.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginOptionsStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginPolicy.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginStartupCheck.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/pluginVersioning.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/reconciler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/refresh.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/schemas.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/validatePlugin.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/walkPluginMarkdown.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/zipCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/plugins/zipCacheAdapters.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/powershell/dangerousCmdlets.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/powershell/parser.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/powershell/staticPrefix.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/preflightChecks.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/privacyLevel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/process.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/processUserInput/processBashCommand.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/processUserInput/processSlashCommand.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/processUserInput/processTextPrompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/processUserInput/processUserInput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/profilerBase.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/promptCategory.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/promptEditor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/promptShellExecution.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/proxy.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/queryContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/queryHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/queryProfiler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/queueProcessor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/readEditContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/readFileInRange.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/releaseNotes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/renderOptions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ripgrep.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sandbox/sandbox-adapter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sandbox/sandbox-ui-utils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sanitization.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/screenshotClipboard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sdkEventQueue.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/fallbackStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/index.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/keychainPrefetch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/macOsKeychainHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/macOsKeychainStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/secureStorage/plainTextStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/semanticBoolean.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/semanticNumber.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/semver.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sequential.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionActivity.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionEnvVars.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionEnvironment.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionFileAccessHooks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionIngressAuth.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionRestore.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionStart.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionState.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionStoragePortable.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionTitle.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sessionUrl.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/set.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/allErrors.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/applySettingsChange.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/changeDetector.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/internalWrites.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/managedPath.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/mdm/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/mdm/rawRead.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/mdm/settings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/permissionValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/pluginOnlyPolicy.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/schemaOutput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/settings.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/settingsCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/toolValidationConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/validateEditTool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/validation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/settings/validationTips.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/bashProvider.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/outputLimits.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/powershellDetection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/powershellProvider.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/prefix.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/readOnlyCommandValidation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/resolveDefaultShell.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/shellProvider.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/shellToolUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shell/specPrefix.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/shellConfig.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sideQuery.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sideQuestion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/signal.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sinks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/skills/skillChangeDetector.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/slashCommandParsing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sleep.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/sliceAnsi.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/slowOperations.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/standaloneAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/startupProfiler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/staticRender.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/stats.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/statsCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/status.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/statusNoticeDefinitions.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/statusNoticeHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/stream.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/streamJsonStdoutGuard.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/streamlinedTransform.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/stringUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/subprocessEnv.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/suggestions/commandSuggestions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/suggestions/directoryCompletion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/suggestions/shellHistoryCompletion.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/suggestions/skillUsageTracking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/suggestions/slackChannelSuggestions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/It2SetupPrompt.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/ITermBackend.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/InProcessBackend.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/PaneBackendExecutor.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/TmuxBackend.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/detection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/it2Setup.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/registry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/teammateModeSnapshot.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/backends/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/constants.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/inProcessRunner.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/leaderPermissionBridge.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/permissionSync.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/reconnection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/spawnInProcess.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/spawnUtils.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/teamHelpers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/teammateInit.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/teammateLayoutManager.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/teammateModel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/swarm/teammatePromptAddendum.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/systemDirectories.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/systemPrompt.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/systemPromptType.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/systemTheme.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/taggedId.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/task/TaskOutput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/task/diskOutput.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/task/framework.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/task/outputFormatting.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/task/sdkProgress.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/tasks.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teamDiscovery.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teamMemoryOps.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teammate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teammateContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teammateMailbox.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/betaSessionTracing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/bigqueryExporter.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/events.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/instrumentation.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/logger.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/perfettoTracing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/pluginTelemetry.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/sessionTracing.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetry/skillLoadedEvent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/telemetryAttributes.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teleport.tsx` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teleport/api.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teleport/environmentSelection.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teleport/environments.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/teleport/gitBundle.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/tempfile.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/terminal.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/terminalPanel.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/textHighlighting.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/theme.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/thinking.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/timeouts.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/tmuxSocket.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/todo/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/tokenBudget.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/tokens.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/toolErrors.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/toolPool.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/toolResultStorage.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/toolSchemaCache.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/toolSearch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/transcriptSearch.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/treeify.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/truncate.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ultraplan/ccrSession.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/ultraplan/keyword.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/unaryLogging.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/undercover.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/user.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/userAgent.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/userPromptKeywords.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/uuid.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/warningHandler.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/which.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/windowsPaths.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/withResolvers.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/words.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/workloadContext.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/worktree.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/worktreeModeEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/xdg.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/xml.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/yaml.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/utils/zodToJsonSchema.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/vim/motions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/vim/operators.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/vim/textObjects.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/vim/transitions.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/vim/types.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/src/voice/voiceModeEnabled.ts` | restored-src/src | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/vendor/audio-capture-src/index.ts` | restored-src/vendor | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/vendor/image-processor-src/index.ts` | restored-src/vendor | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/vendor/modifiers-napi-src/index.ts` | restored-src/vendor | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `restored-src/vendor/url-handler-src/index.ts` | restored-src/vendor | — | 0 | 参考实现或产品目录，关联边界待复核 |
| `scripts/ast-migrator.ts` | scripts/ast-migrator.ts | 3 | 0 | pending |
| `scripts/ci-gate.test.mjs` | scripts/ci-gate.test.mjs | 1 | 0 | pending |
| `scripts/deploy.sh` | scripts/deploy.sh | — | 0 | pending |
| `scripts/test_verify_claude_file_audit.py` | scripts/test_verify_claude_file_audit.py | — | 0 | pending |
| `scripts/update.sh` | scripts/update.sh | — | 0 | pending |
| `scripts/verify-claude-file-audit.py` | scripts/verify-claude-file-audit.py | — | 0 | pending |
| `tsconfig.json` | tsconfig.json | — | 0 | reviewed |
| `turbo.json` | turbo.json | — | 0 | reviewed |

## 已逐文件复核的适配器

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容、重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/cli/src/utils/runtime-event-store.ts` | CLI Runtime 事件文件、replay、CAS | core-local-runtime.ts:81 | 是 | Partial | 否，文件存储为 Host adapter | CV2-020 |
| `apps/cli/src/utils/agent-transcript-port.ts` | 持久会话 transcript 读与 CAS append | core-local-runtime.ts:99 | 是 | Verified | 否，绑定 SessionStore 的 Host adapter | — |
| `apps/gateway/src/run/runtime-event-store.ts` | PostgreSQL Core 事件写入、序号验证与 CAS | worker/core-lifecycle.ts:18 | 是 | Verified | 否，存储实现差异 | — |
| `apps/gateway/src/worker/core-lifecycle.ts` | 事务内调用 Core durable phases | run-runner.ts:288、tool-executor.ts:363 | 是 | Partial | 生产过渡 adapter；未与 inline 工厂共用装配 | — |
| `apps/gateway/src/tool/core-agent-runtime.ts` | 组装 Gateway inline Engine | 仅 core-agent-runtime.spec.ts | 否，测试可达 | Legacy | 与 production durable 装配职责重叠 | CV2-022 |
| `apps/gateway/src/tool/core-tool-host.ts` | 为 inline Engine 验证 ToolInvocation 并调用注册工具 | 仅 inline 工厂与 core-tool-host.spec.ts | 否，测试可达 | Legacy | 仅测试支路 adapter | CV2-022 |
| `apps/gateway/src/worker/run-ownership.ts` | 以 token、attempt、租约检查运行权和写入 | run-runner.ts:117、tool-executor.ts:82 | 是 | Verified | 否，生产持久租约门禁 | CV2-008 |

## Worker、Outbox、MCP 配置及 CLI Skills 逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/src/worker/main.ts` | 独立 Nest Worker 进程入口与信号收尾 | worker:start / docker-compose.yml worker command | 是 | Partial | 显式钩子与 Nest 自动钩子重叠 | CV2-004, CV2-024 |
| `apps/gateway/src/worker/worker.module.ts` | Worker 生产 DI 与模块导入 | worker/main.ts:16 | 是 | Partial | 保留生产装配；空协调适配器 | CV2-007 |
| `apps/gateway/src/worker/worker.service.ts` | 轮询领取、终态确认、过期恢复与结果协调 | worker/main.ts / WorkerModule | 是 | Partial | 常规租约检查与启动恢复分叉 | CV2-007, CV2-008, CV2-009, CV2-024 |
| `apps/gateway/src/worker/tool-outcome-reconciler.ts` | 按身份查询及未知 RunStep 的 CAS 更新 | WorkerService.reconcileUnknownTools | 是 | Partial | 独立于 Core journal 的协调写入 | CV2-007 |
| `apps/gateway/src/run/outbox.service.ts` | 事务入队、锁定、续租和确认重投 | RunService、WorkerService、RunRunner、ToolExecutor | 是 | Partial | 基础设施实现；续租存在时间分叉 | CV2-009, CV2-023 |
| `apps/gateway/src/mcp/mcp-config.loader.ts` | 分层配置、按 id 覆盖及环境变量解析 | MCPClientPool.managerFor | 是 | Duplicate | 与 CLI 配置策略部分重叠 | CV2-018 |
| `apps/cli/src/skills/availability.ts` | 按工作区保存启停并维护有效 Skills 列表 | repl.ts、ui/app.tsx | 是 | Verified | CLI 管理 adapter | — |
| `apps/cli/src/tools/skill-tool.ts` | 加载已发现 Skill 的指令和目录 | tools/index.ts:49 | 是 | Verified | Gateway 的旧 activation 有同类职责 | CV2-017 |
| `apps/cli/src/skills/core-session-skills.ts` | 按发现 catalog 和消息恢复 Skill 约束 | core-local-runtime.ts:83 | 是 | Verified | CLI transcript adapter | CV2-017 |

## CLI 持久会话和模型装配逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/cli/src/utils/session-store.ts` | Session、CAS transcript、journal、fork 及运行元数据 | repl、Ink、core-local-runtime、CLI 子代理 | 是 | Partial | 两条 journal 恢复路径，含旧格式适配 | CV2-011, CV2-012, CV2-020, CV2-025, CV2-026 |
| `apps/cli/src/utils/core-runtime-recovery.ts` | Core 同 Run 的日志核验、settle 与 transcript 回填 | core-local-runtime.ts:82 | 是 | Partial | SDK resume 可达；CLI 普通恢复未走该分支 | CV2-011, CV2-012 |
| `apps/cli/src/llm/core-local-runtime.ts` | CLI 生产 Core 组装，文件事件、journal、模型和工具端口 | Ink/Repl/Print 及 SDK | 是 | Partial | 权威 CLI Core adapter，旧循环仍可达 | CV2-002, CV2-011, CV2-014, CV2-026 |
| `apps/cli/src/llm/core-streaming-model-adapter.ts` | 模型流、工具声明与模型决策投影 | core-local-runtime.ts:88 | 是 | Verified | 流式 provider adapter，与非流式共享部分投影逻辑 | — |
| `apps/cli/src/llm/core-model-adapter.ts` | 非流式模型、移除 execute 并投影工具决策 | core-local-runtime.ts:94，SDK 默认可达 | 是 | Verified | 非流式 provider adapter | — |
| `apps/cli/src/llm/recovery-state.ts` | 持久计划、工作树、子任务的 bounded 文本视图 | llm/chat.ts:497 兼容执行路径 | 是 | Legacy | 行为仍有用，默认 Core 未复用 | CV2-026 |
| `apps/cli/src/llm/model-router.ts` | CLI provider/model 选择和 AI SDK 实例 | repl、Ink、daemon | 是 | Implemented Unverified | Host 路由 adapter；仅真实 local provider fixture 验证 | — |
| `apps/cli/src/llm/chat-image-middleware.ts` | 转换工具结果图片以适配 Chat Completions | model-router.ts:135 | 是 | Implemented Unverified | 协议转换 adapter；本轮未动态跑图片 | — |
| `apps/cli/src/utils/file-system.ts` | 旧导入路径转发共享文件系统 | SessionStore、FileRuntimeEventStore | 是 | Legacy | 生产可达的 re-export 兼容层，没有重复实现 | — |
| `apps/cli/src/approval/types.ts` | CLI 审批结果及历史字符串/hook 适配 | Approval hosts、llm/chat.ts | 是 | Partial | 兼容适配；Core 接口另有布尔投影 | CV2-016 |

## Gateway Run HTTP、审批准入及装配逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/src/run/run.controller.ts` | Run HTTP、审批、步骤与 SSE 入口 | RunModule | 是 | Partial | Controller adapter；保留有序 SSE | CV2-010, CV2-021, CV2-027 |
| `apps/gateway/src/run/run.module.ts` | Run/审批/子代理/Outbox DI | AppModule、ChatModule、WorkerModule | 是 | Verified | 业务模块复用，无重复执行器 | — |
| `apps/gateway/src/run/external-approval.controller.ts` | 外部审批 API 与调用人取值 | RunModule；CLI gateway-approval 与共享 UI | 是 | Verified | CLI 本地审批桥接，和 Run 审批有独立入口 | CV2-016 |
| `apps/gateway/src/run/approval-maintenance.service.ts` | 已批会话授权过期及历史授权清理 | RunModule 生命周期 | 是 | Partial | PG 与单测覆盖授权清理；pending TTL 待确认 | — |
| `apps/gateway/src/tool/tool.types.ts` | Worker 工具、效果和执行上下文契约 | ToolRegistry、ToolExecutor、WorkerAgentTools | 是 | Partial | Host 接口无取消信号，不能替代 Core 工具契约 | CV2-014 |
| `apps/gateway/src/tool/tool.module.ts` | 注册表、产物、Checkpoint 与设备代理装配 | RunModule、WorkerModule | 是 | Verified | 类与 alias 复用同一业务对象；alias 无生产注入命中 | — |
| `apps/gateway/src/tool/tool.registry.ts` | 内建工具与 Host 适配注册 | RunRunner、ToolExecutor、WorkerAgentTools | 是 | Verified | inline 描述符方法关联仅测试的适配器 | CV2-022 |
| `apps/gateway/src/chat/chat.module.ts` | Chat 控制器和服务装配 | AppModule | 是 | Partial | 正常 Run 与旧直驱共享容器 | CV2-003, CV2-017 |
| `apps/gateway/src/ai/model-gateway.ts` | Gateway provider 端口及消息投影契约 | RunRunner、AiModule、GatewayHooks | 是 | Verified | Gateway 模型端口，持久化 adapter 格式独立 | — |
| `packages/contracts/src/chat.ts` | Chat HTTP 请求与消息契约 | Gateway ChatController、共享索引导出 | 是 | Verified | 包含多套 Skill 字段兼容输入 | CV2-017 |

## Gateway RunService、ToolExecutor 与授权端口逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/src/run/run.service.ts` | Run、审批、子树取消、事件投影及事务入队 | RunController、ChatService、Worker、计划调度 | 是 | Partial | Host 持久业务状态仍含 Core 重叠职责 | CV2-010, CV2-027, CV2-029, CV2-030, CV2-031 |
| `apps/gateway/src/worker/tool-executor.ts` | 验证、批准、调用、结果及恢复 | WorkerService.executeAndSettle | 是 | Partial | 生产 durable tool adapter 与 Host 业务推进并存 | CV2-007, CV2-009, CV2-015, CV2-029, CV2-030 |
| `apps/gateway/src/run/subagent-policy.ts` | 子代理工具交集、最大轮次及策略约束验证 | RunRunner、ToolExecutor、SubagentRunsService | 是 | Verified | Host 策略适配，Core 委派协议尚未统一 | CV2-015 |
| `apps/gateway/src/run/subagent-runs.controller.ts` | 外部委派、团队读取和发送消息入口 | RunModule | 是 | Verified | Gateway HTTP adapter | CV2-015 |
| `apps/gateway/src/run/run-inquiry.ts` | 交互问询、响应与选项约束 | RunRunner、RunService、ChatService | 是 | Verified | Gateway 特殊工具协议 | CV2-001 |
| `apps/gateway/src/ai/ai.module.ts` | Worker 模型 provider 实例选择 | WorkerModule | 是 | Implemented Unverified | 生产 provider 装配；本轮只使用 fixture | — |
| `apps/gateway/src/tool/mcp-resource.tools.ts` | MCP 工具发现、显式调用及资源适配 | WorkerAgentTools.onModuleInit | 是 | Implemented Unverified | 经过 ToolExecutor；实际外部查询与取消待验 | CV2-018, CV2-029 |

## Core reducer、执行引擎及 RunRunner 逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `packages/shared/core/src/runtime-contract.ts` | Runtime 状态与事件重放校验 | 文件/Prisma/内存存储，AgentRuntime | 是 | Partial | 共享 reducer | CV2-032 |
| `packages/shared/core/src/agent-runtime.ts` | 持久状态推进、工具 claim/settle 和 reconcile | ToolRuntime、AgentExecutionEngine、CLI recovery | 是 | Partial | 共享写前工具执行状态 | CV2-032 |
| `packages/shared/core/src/agent-execution-engine.ts` | inline 循环及 durable 生命周期与规划 | CLI core-local-runtime，Gateway CoreLifecycle/Runner | 是 | Partial | 两种装配共享同一协议，决策门禁迁移未完成 | CV2-001, CV2-014, CV2-027, CV2-029 |
| `packages/shared/core/src/tool-runtime.ts` | 共享输入校验、审批判定、工具派发 | AgentExecutionEngine inline | 是 | Partial | Gateway durable 主线另由 ToolExecutor 执行 | CV2-014, CV2-016 |
| `packages/shared/core/src/runtime-memory-store.ts` | 内存事件流、重放和 CAS | 测试及包公共导出 | 仅测试及公共导出 | Implemented Unverified | 测试装配；生产符号未命中 | — |
| `packages/shared/core/src/context-engine.ts` | 压缩接受条件、历史边界、缓存身份 | Gateway RunRunner、CLI compaction | 是 | Partial | 完整生命周期仍为两端分别实现 | CV2-013 |
| `packages/shared/core/src/skills-runtime.ts` | 发现条目优先级、权限交集函数 | CLI skills loader 调用 resolveSkills | 是 | Partial | 公共交集 helper 未见生产调用 | CV2-006, CV2-017 |
| `packages/shared/core/src/network/mcp-pagination.ts` | 跨 Host MCP 工具列表分页 | CLI McpClientManager、Gateway MCPClientManager | 是 | Verified | 共享实现 | CV2-018 |
| `packages/shared/core/src/tokenizer.ts` | 共享 Tiktoken 编码选择与缓存 | CLI compaction、Gateway RunRunner | 是 | Verified | 共享计数 adapter | CV2-013 |
| `apps/gateway/src/worker/run-runner.ts` | fencing、上下文、模型调用、后续分派和 RunStep 持久化 | WorkerService.executeAndSettle | 是 | Partial | Core durable 协议之外仍有 Host 推进 | CV2-001, CV2-013, CV2-015, CV2-027, CV2-028, CV2-033 |

## Chat、Session 与客户端适配逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/src/chat/chat.controller.ts` | Chat SSE、入口授权、会话分支与旧自驱路由 | ChatModule；Web、Desktop 和 CLI | 是 | Partial | 支持 Run 和旧 SkillOrchestrator 两条路径 | CV2-003, CV2-017, CV2-034, CV2-035 |
| `apps/gateway/src/chat/chat.service.ts` | 创建 Run、输出事件投影与 IM 非流式轮询 | ChatController | 是 | Partial | 和 Run SSE 使用同一事件但独立投影；残留模型目录 | CV2-030, CV2-034, CV2-036 |
| `apps/gateway/src/session/session.service.ts` | Gateway 会话、分支、工作区快照及消息持久化 | SessionController、ChatController、旧 orchestrator | 是 | Partial | 持久会话 Host 实现；父节点校验缺口 | CV2-035 |
| `apps/gateway/src/session/session.controller.ts` | Session CRUD、fork 和工作区绑定的 HTTP 入口 | SessionModule；CLI/Web/Desktop | 是 | Verified | Gateway HTTP adapter | — |
| `apps/gateway/src/session/session.module.ts` | Session 与会话分享模块装配 | AppModule、ChatModule | 是 | Verified | Nest 原生 DI | — |
| `packages/ui/src/lib/useChatSession.ts` | 共享消息树、流投影及停止行为 | ChatSession，Web/Desktop | 是 | Partial | 客户端树投影与后端 messagePath 独立 | CV2-034, CV2-035 |
| `apps/cli/src/llm/gateway-session.ts` | 远程 Session 列表、继续、fork，新建工作区快照 | CLI repl、sessions commands | 是 | Verified | 远程 API adapter | CV2-011 |
| `apps/cli/src/llm/gateway-run-events.ts` | 远程 Run SSE 游标、断线重连与去重 | CLI tasks --follow、SDK | 是 | Partial | 消费者依赖服务端序号及 done，一次事件丢失不可自行补齐 | CV2-010, CV2-021 |
| `apps/web/src/app/actions/sessions.ts` | 服务端会话创建、重命名、删除及页面刷新 | Web App.tsx | 是 | Verified | 原生服务端 mutation adapter | — |
| `apps/web/src/app/actions/gateway.ts` | Next 服务端 Gateway 转发与错误处理 | Web session、projects、skills actions | 是 | Implemented Unverified | Host transport；本轮未运行 Next UI | — |

## Prisma、Run 契约与质量门逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/prisma/migrations/20260914043000_add_agent_run_foundation/migration.sql` | Run、RunEvent、Outbox 的表、关联和索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000000_add_run_step/migration.sql` | RunStep 唯一步骤序号与 FK | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000001_add_run_approval/migration.sql` | 初代 RunApproval 表及 Run 关联 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000002_add_run_priority/migration.sql` | Run 与 Outbox 优先级和领取索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000003_add_run_artifact/migration.sql` | Run 产物引用、唯一存储键 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000004_drop_session_legacy_run_fields/migration.sql` | 清除旧 Session 运行字段 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260916000002_approval_detach_run/migration.sql` | 允许外部审批、回填历史 userId | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20260916000003_drop_approval_requests/migration.sql` | 删除旧轨审批表 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261116000001_run_ownership/migration.sql` | Run fencing token、job、attempt 列 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261116000002_approval_binding/migration.sql` | 精确审批授权指纹、策略版本及索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261116000003_tool_idempotency/migration.sql` | 工具步骤幂等键唯一索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261117000001_subagent_runs/migration.sql` | 父子 Run 关联与父级工具键唯一索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261122000000_runtime_core_events/migration.sql` | 独立 Core 事件流与序号唯一索引 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Verified | 版本化 SQL；发布入口覆盖缺口 | CV2-005 |
| `apps/gateway/prisma/migrations/20261122010000_tool_idempotency_backfill/migration.sql` | 历史工具幂等键回填 | Prisma migrate deploy；基线容器启动使用 db push | 部署迁移入口；默认镜像未覆盖 | Partial | 版本化 SQL；发布入口覆盖缺口 | CV2-005, CV2-037 |
| `packages/contracts/src/run.ts` | Run、步骤、审批、Outbox 与事件 schema | RunController、RunService、Worker、CLI SDK | 是 | Partial | 仍与 RuntimeCoreEvent 区分；兼容旧 Run 投影 | CV2-010, CV2-032 |
| `packages/contracts/package.json` | 共享运行协议编译和测试入口 | pnpm workspace，所有端依赖 | 是 | Verified | 公共包配置 | — |
| `.github/workflows/ci.yml` | 基础检查、PG 和故障验收 | GitHub PR、push、deploy | 是 | Partial | 三项 CLI 用例默认跳过 | CV2-019 |
| `.github/workflows/deploy.yml` | 镜像构建、质量门和发布触发 | GitHub Actions | 是 | Partial | 部署未钉扎构建 digest | CV2-038 |
| `apps/gateway/Dockerfile` | Gateway 生产镜像构建与默认启动 | 镜像发布、Compose | 是 | Partial | schema push 与版本化迁移路径分叉 | CV2-004, CV2-005 |
| `apps/gateway/prisma.config.js` | Prisma CLI 数据源与默认 URL | Prisma CLI | 是 | Verified | 本地/容器启动配置；探针显式传隔离 URL | — |

## 剩余 Prisma 迁移与 Compose 逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/prisma/migrations/20260420030753_add_rag_and_tracing/migration.sql` | 用户、会话、消息、旧审批、Skills、MCP 与 RAG 早期基表 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260605032918_change_embedding_to_vector/migration.sql` | pgvector 扩展、文档数据转换与知识项目 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000005_add_space_boundary/migration.sql` | 写入 Work Space、成员和旧数据归属 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000006_finalize_space_boundary/migration.sql` | Space 非空、外键、文档归属与组合索引 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000007_add_code_projection/migration.sql` | Code 仓库、Diff、Review，及 Code Space 种子 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000008_add_work_projection/migration.sql` | Work 项目与任务投影 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000009_add_terminal_projection/migration.sql` | 终端历史投影与 Space 归属 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000010_add_life_projection/migration.sql` | Life Space 记忆投影 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260915000011_add_audit_logs/migration.sql` | 持久工具审计表、用户和 Space 外键 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20260916000001_add_skill_versioning/migration.sql` | 初始化历史 SkillVersion 兼容及版本存储 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261118000001_session_workspace_path/migration.sql` | 会话本地工作区路径 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261118000002_session_workspace_snapshot/migration.sql` | 会话工作区快照 JSON | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261118000003_reusable_workspaces/migration.sql` | 可复用工作区及会话外键 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000004_workspace_hosts/migration.sql` | 持久设备 Host、唯一身份与凭据哈希 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000005_login_sessions/migration.sql` | 登录会话与用户过期索引 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000006_login_session_activity/migration.sql` | 登录活动回填与非空限制 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000007_conversation_metadata/migration.sql` | 会话项目关联与收藏 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000008_conversation_pin/migration.sql` | 会话置顶字段 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000009_conversation_share/migration.sql` | 按收件人分享的分支快照 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261119000010_public_conversation_share/migration.sql` | 公开分享的单会话快照 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261121000001_run_schedules/migration.sql` | 持久调度、授权归属和到期索引 | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/20261121000002_session_active_skill/migration.sql` | 会话已选 Skill ID | Prisma migrate deploy | 版本化迁移入口 | Verified | 版本化 SQL；已在隔离 PG 应用 | CV2-005 |
| `apps/gateway/prisma/migrations/migration_lock.toml` | Prisma 迁移 provider 锁定 | Prisma migrate deploy | 版本化迁移入口 | Verified | PostgreSQL 迁移元数据 | — |
| `docker-compose.yml` | 常规平台/Worker 与集成 profile 装配 | docker compose 默认入口 | 是 | Partial | Worker 不等待 schema 就绪 | CV2-038, CV2-039 |
| `docker-compose.prod.yml` | 独立生产 Gateway/Web/PostgreSQL/Redis | docker compose -f 生产规格 | 是 | Partial | 独立规格 Worker 缺失 | CV2-004, CV2-038 |
| `apps/gateway/src/prisma/prisma.module.ts` | 全局 Prisma 池与 provider 注入 | AppModule、WorkerModule、SessionModule | 是 | Verified | 共享数据库连接装配 | — |

## Workspace Host 与 Device RPC 逐文件复核

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 兼容/重复判断 | 问题 |
|---|---|---|---|---|---|---|
| `apps/gateway/src/tool/device-rpc.broker.ts` | 设备请求持久化、稳定 ID、结果查询与超时 | ToolRegistry → DeviceTools → Worker ToolExecutor | 是 | Partial | 设备 IO adapter | CV2-040 |
| `apps/gateway/src/chat/device-rpc.dispatcher.ts` | 领取在线设备投递并按 Gateway owner 落库 | RpcModule 生命周期 | 是 | Partial | 独立于 run/tool outbox 的传输消费者 | CV2-040 |
| `apps/gateway/src/chat/rpc.gateway.ts` | Socket 鉴权、连接路由、超时和返回身份核验 | RpcModule；DeviceRpcDispatcher 与旧工具通道 | 是 | Partial | Host 认证与兼容 CLI 通道共存 | CV2-040 |
| `apps/gateway/src/chat/rpc.module.ts` | Gateway Socket 和设备 Dispatcher 装配 | ChatModule、SkillModule | 是 | Verified | 生产 DI | — |
| `apps/gateway/src/tool/device.tools.ts` | 设备文件、notebook、LSP 注册与输入校验 | ToolRegistry；Worker ToolExecutor | 是 | Verified | 设备工具 adapter | — |
| `apps/cli/src/workspace-host.ts` | Desktop utility process IPC 入口 | Desktop WorkspaceHost.launch | 是 | Implemented Unverified | 本轮未运行 Electron | — |
| `apps/cli/src/workspace-host-connection.ts` | 认证 Socket、重连和设备请求路由 | CLI remote、Desktop utility process | 是 | Verified | 两个 Host 共用连接实现 | CV2-040 |
| `apps/cli/src/tools/notebook-rpc.ts` | 工作区快照、根和本地策略校验及工具执行 | Workspace Host connector、CLI daemon | 是 | Verified | CLI 与 Desktop 共用对本地工具的映射 | — |
| `apps/gateway/src/workspace/workspace-host.controller.ts` | 注册、撤销及身份 HTTP 入口 | WorkspaceModule；Desktop、CLI | 是 | Verified | HTTP adapter | — |
| `apps/gateway/src/workspace/workspace-host.service.ts` | 设备注册、凭据哈希验证和撤销 | WorkspaceHostController、RpcGateway | 是 | Verified | 持久 Host 认证 | — |
| `apps/gateway/src/workspace/workspace.controller.ts` | 工作区配置 CRUD 的 HTTP 路由 | WorkspaceModule；桌面与 CLI | 是 | Verified | HTTP adapter | — |
| `apps/gateway/src/workspace/workspace.service.ts` | 工作区用户绑定、配置版本 CAS 和归档 | WorkspaceController | 是 | Verified | 工作区持久层 | — |
| `apps/gateway/src/workspace/workspace.module.ts` | 工作区及 Host 管理 Nest DI | AppModule、RpcModule | 是 | Verified | 生产 DI | — |
| `packages/contracts/src/workspace.ts` | Workspace 配置、快照、根路径与平台约束 | Gateway/CLI/共享 UI | 是 | Verified | 共享验证契约 | — |
| `packages/contracts/src/lsp.ts` | LSP 设备工具 schema | DeviceTools、CLI 本地 LSP | 是 | Verified | 共享工具契约 | — |
| `apps/desktop/src/main/workspace-host.ts` | 设备注册、凭据存储和 utility process 监督 | Desktop main | 是 | Implemented Unverified | Electron 监督进程，本轮未启动真实 Desktop | — |
| `apps/desktop/src/main/workspace-host-identity.ts` | 按 Gateway 与账号生成并读取本地身份 | Desktop WorkspaceHost | 是 | Implemented Unverified | Desktop 文件身份 adapter | — |

## Desktop 原生入口及构建

| 文件 | 职责 | 调用方 | 生产可达 | 架构状态 | 边界 | 问题 |
|---|---|---|---|---|---|---|
| `apps/desktop/src/main/index.ts` | 窗口、原生 IPC 与 Workspace Host 生命周期 | Electron package main | 是 | Partial | 原生项目路径使用独立 IPC | CV2-041 |
| `apps/desktop/src/preload/index.ts` | 向 renderer 暴露原生及 Workspace Host IPC | BrowserWindow preload | 是 | Partial | Electron bridge adapter | CV2-041 |
| `apps/desktop/electron.vite.config.ts` | Desktop 构建、Gateway 配置与 CLI Host bundle | electron-vite | 是 | Implemented Unverified | 复用 CLI Host 源码；本轮未构建 | — |
| `apps/desktop/package.json` | 构建、测试及启动入口 | pnpm/Electron | 是 | Verified | Desktop workspace 配置 | — |
| `apps/desktop/tsconfig.json` | Node 与 renderer 类型检查项目引用 | TypeScript | 是 | Implemented Unverified | 构建配置 | — |
| `apps/desktop/tsconfig.node.json` | 主进程、preload 与构建配置类型范围 | typecheck:node | 是 | Implemented Unverified | 构建配置 | — |
| `apps/desktop/tsconfig.web.json` | renderer 和共享 UI 类型范围 | typecheck:web | 是 | Implemented Unverified | 构建配置 | — |

### OLO 范围修正

基线 products/olo 共 159 条，原以产品目录整体暂列排除。源码复核发现独立 Swift App、Watch、Agent 生命周期和 Python runtime/API/工具适配，以及迁移、配置、合约、评估和测试。原范围包括其他 Host，#111 又明确 OLO 的共享 Core 目标。将 158 条移回待审，其中部分文件后续可根据依赖与用途再次排除。硬件产品示意图仍属于视觉素材。基线与本地 7d963c45 的 OLO 路径差异需分批验证。参考目录 restored-src 仍单列，其在自研代码中发现的引用是注释或迁移对照资料，完整排除复核仍待完成。
