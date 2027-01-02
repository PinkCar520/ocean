-- Unified extension grants, installs and audit
-- (docs/specs/explore-extensions.md). Token material is stored only
-- as AES-256-GCM ciphertext plus a last-four hint.
CREATE TABLE "extension_grants" (
    "id" TEXT NOT NULL,
    "extensionKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountLabel" TEXT,
    "accessTier" TEXT NOT NULL DEFAULT 'read',
    "scopes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "failureReason" TEXT,
    "authMethod" TEXT NOT NULL DEFAULT 'oauth-discovery',
    "tokenCiphertext" TEXT,
    "tokenHint" TEXT,
    "expiresAt" TIMESTAMP(3),
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "extension_grants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "extension_installs" (
    "id" TEXT NOT NULL,
    "extensionKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "installedVersion" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "health" TEXT NOT NULL DEFAULT 'unknown',
    "lastCheckedAt" TIMESTAMP(3),
    "syncState" TEXT NOT NULL DEFAULT 'synced',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "extension_installs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "extension_audits" (
    "id" TEXT NOT NULL,
    "extensionKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extension_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "extension_grants_extensionKey_userId_key"
    ON "extension_grants"("extensionKey", "userId");
CREATE INDEX "extension_grants_userId_idx" ON "extension_grants"("userId");
CREATE UNIQUE INDEX "extension_installs_extensionKey_userId_key"
    ON "extension_installs"("extensionKey", "userId");
CREATE INDEX "extension_installs_userId_idx" ON "extension_installs"("userId");
CREATE INDEX "extension_audits_extensionKey_userId_idx"
    ON "extension_audits"("extensionKey", "userId");

ALTER TABLE "extension_grants"
    ADD CONSTRAINT "extension_grants_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extension_installs"
    ADD CONSTRAINT "extension_installs_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
