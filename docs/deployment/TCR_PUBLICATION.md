# TCR image publication and stack parity (R04)

Both Compose environments declare the same seven services: gateway, worker, web, inference, postgres, redis, migrate. Gateway/worker/migrate share one image; migrate exits after Prisma migration. Development builds locally and uses the same pinned upstream database/cache images. Production uses five TCR digest references. Existing development databases initialized using db push must be backed up and baselined before enabling migrate; never reset an existing database just to pass startup.

## Administrator setup before merging

Create private TCR Personal repositories ocean-gateway, ocean-web, ocean-inference, ocean-postgres, ocean-redis in the actual Ocean namespace. Set repository variable TCR_NAMESPACE to that namespace and production environment secrets TCR_USERNAME/TCR_PASSWORD to the registry credential able to push/pull the five repositories (Personal Edition uses an account-level Docker credential; CAM API permissions do not provide independent Docker credentials). Keep production restricted to main. Never commit credentials.

On main, the quality gate checks Compose topology, dependencies, pinned upstream sources and the built Inference image's health and embedding HTTP contract (mock provider). Then build three Ocean images and mirror the exact upstream PostgreSQL and Redis manifests. Mirroring fails closed if TCR changes the digest or cannot store the upstream manifest. All five revision tags must resolve to their expected digests before ocean-release.json is uploaded. Docker Hub publication remains paused. Signed production promotion is separately opt-in after verified publication; a server-local pull controller applies it. See the CD runbook.

## Server acceptance (separate)

Use OCEAN_IMAGE_PREFIX=<verified-registry>/<namespace> and OCEAN_GATEWAY_DIGEST, OCEAN_WEB_DIGEST, OCEAN_INFERENCE_DIGEST, OCEAN_POSTGRES_DIGEST, OCEAN_REDIS_DIGEST from the verified manifest. Create private secrets/gateway.env, secrets/worker.env, secrets/inference.env; Inference Service only needs its model provider configuration. Supply DATABASE_URL and POSTGRES_PASSWORD locally. Use an independent read-only registry identity where supported; Personal Edition does not provide this separation. Do not claim registry-level least privilege without verifying the credential. Keep Inference Service, PostgreSQL and Redis internal. Validate migration, six healthy long-running services, actual provider embedding and skill matching before calling production accepted. No real provider credential is used in CI.

Do not enable version cleanup until production and rollback digests are protected.

Upstream mirroring first verifies the revision tag, then checks whether the pinned digest is already present in the target repository. Existing content is retagged within TCR; only missing content is copied from Docker Hub. Copies are bounded to three five-minute attempts per image, with backoff and a workflow step timeout. Unauthenticated registry probes report DNS, TCP and TLS timings; these are connectivity diagnostics, not upload throughput measurements. Digest verification remains mandatory.

## Hong Kong evaluation

Set repository variable `TCR_REGISTRY` to either `ccr.ccs.tencentyun.com` (default) or `hkccr.ccs.tencentyun.com`. Manual publication may override this choice for a single main-branch run. All authenticated publication jobs and release references use the same validated registry. The existing production Compose configuration is not changed by publication. Keep Guangzhou as the default until Hong Kong push and uncached CVM pull are accepted.

Manually dispatch Hong Kong TCR transfer benchmark on main. It pushes a unique 32 MiB random payload to a non-release network-test tag in the Hong Kong gateway repository, reports elapsed push time and an immutable digest reference for separate CVM pull testing. It does not change Guangzhou, deploy containers, or delete remote tags. The administrator can remove test tags after measurement. The benchmark uses the existing production environment secrets; no new credentials are needed if the account-level login works in both regions. Check public traffic charges before additional pull testing.


## Continuous deployment

See [production CD runbook](PRODUCTION_CD.md). The signed production promotion job is disabled unless OCEAN_CD_ENABLED is explicitly set to true. Server reconciliation is separately enabled by its operator. Publication alone does not change the server.

All credential-only jobs use `environment: { name: production, deployment: false }` (mapping syntax in the workflows). This preserves protected Environment credential access without generating misleading production deployment history. Publication and benchmark results remain in Actions; actual production status is server-local until status reporting is implemented.
