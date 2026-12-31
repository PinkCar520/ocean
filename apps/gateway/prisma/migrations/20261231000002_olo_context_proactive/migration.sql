-- Observation ingest and proactive notification center. Observations
-- are device-issued (obs_* id), idempotent per user key, ordered by
-- the device outbox sequence. Suggestions are rule-evaluated; the
-- price tier and zero model cost are recorded for cost audit.
ALTER TABLE "olo_devices" ADD COLUMN "lastObservationSequence" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "olo_observations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "bodyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "sourceProvider" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "serverReceivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3),
    "confidence" DOUBLE PRECISION NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "permissionScope" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "sequence" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "olo_observations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "olo_observations_userId_idempotencyKey_key" ON "olo_observations"("userId", "idempotencyKey");
CREATE UNIQUE INDEX "olo_observations_deviceId_sequence_key" ON "olo_observations"("deviceId", "sequence");
CREATE INDEX "olo_observations_userId_subjectId_validUntil_idx" ON "olo_observations"("userId", "subjectId", "validUntil");

ALTER TABLE "olo_observations"
    ADD CONSTRAINT "olo_observations_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "olo_observations"
    ADD CONSTRAINT "olo_observations_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "olo_devices"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "olo_proactive_notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "observationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "proposedAt" TIMESTAMP(3) NOT NULL,
    "readAt" TIMESTAMP(3),
    "actedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "priceTier" TEXT NOT NULL,
    "evaluationMode" TEXT NOT NULL DEFAULT 'rules',
    "modelCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "olo_proactive_notifications_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "olo_proactive_notifications_userId_status_createdAt_idx" ON "olo_proactive_notifications"("userId", "status", "createdAt");
CREATE INDEX "olo_proactive_notifications_userId_eventKey_proposedAt_idx" ON "olo_proactive_notifications"("userId", "eventKey", "proposedAt");

ALTER TABLE "olo_proactive_notifications"
    ADD CONSTRAINT "olo_proactive_notifications_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
