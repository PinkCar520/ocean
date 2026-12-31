-- Device actions and receipts (DESIGN.md 4.7). Server-origin rows are
-- dispatched only after the shared permission chain allowed the tool
-- call in a durable Run; local-origin rows are device-reported
-- receipts recorded as audit facts, never as authorization.
CREATE TABLE "olo_device_actions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "bodyId" TEXT NOT NULL,
    "runId" TEXT,
    "toolCallId" TEXT,
    "toolName" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "arguments" JSONB NOT NULL,
    "providerRef" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "summary" TEXT NOT NULL DEFAULT '',
    "localConfirmation" TEXT,
    "payloadHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "olo_device_actions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "olo_device_actions_runId_toolCallId_key"
    ON "olo_device_actions"("runId", "toolCallId");
CREATE INDEX "olo_device_actions_deviceId_status_createdAt_idx"
    ON "olo_device_actions"("deviceId", "status", "createdAt");
CREATE INDEX "olo_device_actions_userId_runId_idx"
    ON "olo_device_actions"("userId", "runId");

ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_origin_check"
    CHECK ("origin" IN ('server', 'local'));
ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_status_check"
    CHECK ("status" IN ('prepared', 'submitted', 'accepted', 'rejected',
        'outcome_unknown', 'completed', 'verified', 'expired'));
ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_local_confirmation_check"
    CHECK ("localConfirmation" IS NULL OR "localConfirmation" IN
        ('confirmed', 'denied', 'not_required'));
-- A server action is bound to its Run and tool call; a local receipt
-- never claims a Run it did not come from.
ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_origin_binding_check"
    CHECK (("origin" = 'server' AND "runId" IS NOT NULL AND "toolCallId" IS NOT NULL)
        OR ("origin" = 'local' AND "runId" IS NULL AND "toolCallId" IS NULL));

ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "olo_devices"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "olo_device_actions"
    ADD CONSTRAINT "olo_device_actions_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "agent_runs"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
