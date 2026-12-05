# M01-E · Production visual acceptance

This suite navigates the actual Next.js application route and Desktop renderer entry point. It uses a local read-only HTTP data server with explicit responses, not a production account or a replacement for the real PostgreSQL/Gateway/Worker tests. Unknown APIs fail with 501; writes fail with 405. The isolated visual identity is never used in a deployed service.

Candidate screenshots and per-test evidence manifests are published in the `engineering-browser-visual` artifact. The separate `engineering-browser-behavior` artifact retains primitive and real Gateway/Worker evidence. Both matrix lanes are required when the Browser workflow is in scope; their test modes use separate runners and do not share fixtures, server ports, or mutable database state. The initial scope is signed-out entrypoints, chat, history, projects, skills, both Workflows tabs, search, account menu, permission picker, project detail, the MCP empty state, and the six actual settings tabs, for English/Chinese and light/dark on both hosts. Account includes the existing ProfileTab. The signed-out flow captures both languages and adds a 390 × 844 Web login viewport.

The capture step waits for content specific to each settings tab and for the account device table and Skills empty state. It also waits for the content to finish fading in. This prevents a visible tab label, empty panel, or loading skeleton from being accepted as a completed screen. Next.js development indicators are disabled only in visual mode.

This is a candidate-capture stage: no approved pixel baseline is implied. The reviewer must inspect actual screenshots, close defects, extend coverage (populated skills and MCP servers, skill studio, live-run states, sharing, upgrade, marketing, additional responsive layouts, and explicit error/loading states), and explicitly approve reference images before claiming full acceptance. Keep protected settings appearance unchanged. Existing real integration tests remain required.

Run locally with installed locked dependencies and Chromium/Electron:
```sh
OCEAN_BROWSER_VISUAL_TEST=1 node scripts/engineering/browser/run.mjs
```

## Review checkpoint

[Quality Gate #1004](https://github.com/PinkCar520/ocean/actions/runs/47063043385) generated [134 candidates](https://github.com/PinkCar520/ocean/actions/runs/47063043385/artifacts/15699250707) on `027fba5` with no recorded request or page failures. The reviewer confirmed the project upload label is readable in all four dark Web/Desktop and EN/ZH captures. The automated visual suite enforces 4.5:1 in both modes. The earlier candidate surfaced a separate localization gap: the Workflows page was displayed in Chinese when the app was set to English. The successor candidate should verify both localized Workflows tabs. This checkpoint is evidence for the stated cases only, not a pixel baseline approval or a full product sign-off.
