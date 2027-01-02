-- Community catalog entries synced from the public protocol
-- registry, layered under official presets.
CREATE TABLE "extension_catalog_entries" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "registryName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "entity" JSONB NOT NULL,
    "health" TEXT NOT NULL DEFAULT 'unknown',
    "lastCheckedAt" TIMESTAMP(3),
    "delisted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "extension_catalog_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "extension_catalog_entries_key_key" ON "extension_catalog_entries"("key");
CREATE UNIQUE INDEX "extension_catalog_entries_registryName_key" ON "extension_catalog_entries"("registryName");
CREATE INDEX "extension_catalog_entries_category_idx" ON "extension_catalog_entries"("category");
CREATE INDEX "extension_catalog_entries_delisted_idx" ON "extension_catalog_entries"("delisted");
