# ElevenLabs development tooling

Scope: CD01 supplier development only. The production Gateway continues to use the existing native Fetch/WebSocket adapters and shared SpeechProviderPort. No runtime dependency, credential, voice, provider protocol or deployment configuration is changed.

## Local commands (macOS/Linux, Node and npm required)

- `pnpm elevenlabs:help` — show official CLI command help.
- `pnpm elevenlabs:skills` — invoke the official CLI's generate-skills in ignored `reports/engineering/elevenlabs-cli/`. Generated files are local reference material, not committed or loaded by the product.
- `pnpm elevenlabs:check` — explicitly check the existing local project credential with `onboard check`. Run only when a local test credential is available. Do not execute any subsequent onboarding instruction automatically. The GitHub secret is not accessible locally and no new key is required for CI.

The helper uses `npx -y @elevenlabs/cli@1.16.1`, pinned to the verified official release, with telemetry disabled. First use may download the CLI package. On Windows use the direct pinned npx command manually; do not run browser onboarding unless explicitly authorized. Help and generation receive a restricted environment, no evaluation credential and run outside the root dotenv directory. Never put a key on the command line or in chat. Inspect generated and upstream references as documentation; no automated command execution from vendor output.

## Official Skills

Four selected upstream Skills and their STT/TTS references are copied without modification from ElevenLabs' MIT-licensed skills repository at commit `2a0bc1b03965fc70e6ae1990ccb877da4e2187fe`. LICENSE and exact Git blob hashes are retained. The project-specific entry point is `.agents/skills/elevenlabs-development/SKILL.md`, also referenced by root AGENTS.md. The vendor files are intentionally kept outside `agents/skills`, the product's runtime skills directory. Generic upstream directions to install SDKs or initialize credentials are not authorized by this integration.

## Acceptance

The deterministic test checks fixed command dispatch, environment isolation and vendor blob identity; it does not execute an external CLI or use provider credits in CI. Actual local CLI execution, generated skill contents and local credential diagnosis must be verified separately. Existing paid speech acceptance stays independent; on 55cdcd5 the real STT and realtime STT passed and both TTS operations returned 402. Do not change the configured Anna Su voice or mask that blocker.

Official sources:
- https://github.com/elevenlabs/cli/releases/tag/v1.16.1
- https://www.npmjs.com/package/@elevenlabs/cli/v/1.16.1
- https://github.com/elevenlabs/skills/tree/2a0bc1b03965fc70e6ae1990ccb877da4e2187fe
- https://elevenlabs.io/docs/eleven-api/quickstart/
- https://docs.github.com/en/actions/reference/security/secure-use
