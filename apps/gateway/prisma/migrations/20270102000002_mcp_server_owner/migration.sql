-- Custom servers are per-user self-service; existing rows stay
-- deployment-global (ownerId NULL, administrator-managed).
ALTER TABLE "mcp_servers" ADD COLUMN "ownerId" TEXT;
CREATE INDEX "mcp_servers_ownerId_idx" ON "mcp_servers"("ownerId");
ALTER TABLE "mcp_servers"
    ADD CONSTRAINT "mcp_servers_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
