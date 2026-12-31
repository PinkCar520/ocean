-- Registered device identity replaces static environment binding.
-- Only the credential hash is stored. Revoked/deregistered rows are
-- retained so later calls remain attributable in audit.
CREATE TABLE "olo_devices" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "bodyId" TEXT NOT NULL,
    "name" TEXT,
    "platform" TEXT,
    "credentialHash" TEXT NOT NULL,
    "credentialVersion" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "revokedAt" TIMESTAMP(3),
    "deregisteredAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "olo_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "olo_devices_bodyId_key" ON "olo_devices"("bodyId");
CREATE UNIQUE INDEX "olo_devices_credentialHash_key" ON "olo_devices"("credentialHash");
CREATE INDEX "olo_devices_userId_status_idx" ON "olo_devices"("userId", "status");

ALTER TABLE "olo_devices"
    ADD CONSTRAINT "olo_devices_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
