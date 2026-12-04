-- DropIndex
DROP INDEX "agent_runs_userId_idempotencyKey_key";

-- AlterTable
ALTER TABLE "agent_runs" ADD COLUMN     "idempotencyScope" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "agent_runs_userId_idempotencyScope_idempotencyKey_key" ON "agent_runs"("userId", "idempotencyScope", "idempotencyKey");
