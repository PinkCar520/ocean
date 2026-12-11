# Ocean Ink

`@ocean/ink` is Ocean's workspace-owned terminal renderer, based on Ink 8.0.0. Imported from [Ink v8.0.0](https://github.com/vadimdemedes/ink/tree/26d2c3f83008142061c22267482489588cc3823c), commit `26d2c3f83008142061c22267482489588cc3823c`. The original MIT license is retained in [license](license).

## Development

From the Ocean repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ocean/ink build
pnpm --filter @ocean/ink test
pnpm --filter @ocean/cli test
```

Keep the upstream regression tests, fixtures, helpers, benchmarks and test-dependent examples. Changes to renderer behavior must be covered by focused regression tests and CLI integration tests. The package is maintained through the Ocean monorepo; upstream standalone CI and documentation assets are not required.

Lint rules are maintained centrally in `scripts/engineering/ink-lint.config.mjs` and run by the package's existing lint and test scripts.
