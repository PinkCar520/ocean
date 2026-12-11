# Ocean Ink

`@ocean/ink` is Ocean's workspace-owned terminal renderer, based on Ink 8.0.0. See [UPSTREAM.md](UPSTREAM.md) for the exact upstream revision and [license](license) for the MIT license.

## Development

From the Ocean repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ocean/ink build
pnpm --filter @ocean/ink test
pnpm --filter @ocean/cli test
```

Keep the upstream regression tests, fixtures, helpers, benchmarks and test-dependent examples. Changes to renderer behavior must be covered by focused regression tests and CLI integration tests. The package is maintained through the Ocean monorepo; upstream standalone CI and documentation assets are not required.
