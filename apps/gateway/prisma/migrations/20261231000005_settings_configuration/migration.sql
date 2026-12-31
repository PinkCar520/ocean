-- Settings configuration (docs/architecture/settings-configuration.md):
-- UI-managed provider configs (API keys stored only as AES-256-GCM
-- ciphertext plus a last-four hint) and project organisation fields.
CREATE TABLE "provider_configs" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "baseUrl" TEXT,
    "model" TEXT,
    "apiKeyCiphertext" TEXT,
    "apiKeyHint" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "provider_configs_providerId_key"
    ON "provider_configs"("providerId");

ALTER TABLE "knowledge_projects"
    ADD COLUMN "pinned" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "archivedAt" TIMESTAMP(3),
    ADD COLUMN "worktreePath" TEXT,
    ADD COLUMN "worktreeBranch" TEXT;
