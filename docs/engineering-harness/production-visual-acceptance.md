# M01-E · Production visual acceptance

This suite navigates the actual Next.js application route and Desktop renderer entry point. It uses a local read-only HTTP data server with explicit responses, not a production account or a replacement for the real PostgreSQL/Gateway/Worker tests. Unknown APIs fail with 501; writes fail with 405. The isolated visual identity is never used in a deployed service.

Candidate screenshots and per-test evidence manifests are published in the existing engineering-browser artifact. The initial scope is signed-out entrypoints, chat, history, projects, skills, workflows, search, account menu, permission picker, project detail, the MCP empty state, and the six actual settings tabs, for English/Chinese and light/dark on both hosts. Account includes the existing ProfileTab. The signed-out flow captures both languages and adds a 390 × 844 Web login viewport.

The capture step waits for content specific to each settings tab and for the account device table and Skills empty state. It also waits for the content to finish fading in. This prevents a visible tab label, empty panel, or loading skeleton from being accepted as a completed screen. Next.js development indicators are disabled only in visual mode.

This is a candidate-capture stage: no approved pixel baseline is implied. The reviewer must inspect actual screenshots, close defects, extend coverage (populated skills and MCP servers, skill studio, live-run states, sharing, upgrade, marketing, additional responsive layouts, and explicit error/loading states), and explicitly approve reference images before claiming full acceptance. Keep protected settings appearance unchanged. Existing real integration tests remain required.

Run locally with installed locked dependencies and Chromium/Electron:
```sh
OCEAN_BROWSER_VISUAL_TEST=1 node scripts/engineering/browser/run.mjs
```
