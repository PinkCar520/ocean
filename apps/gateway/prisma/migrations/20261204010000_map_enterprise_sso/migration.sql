-- AlterTable
ALTER TABLE "organization_memberships" ADD COLUMN     "ssoIssuer" TEXT,
ADD COLUMN     "ssoSubject" TEXT;

-- AlterTable
ALTER TABLE "spaces" ADD COLUMN     "organizationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "organization_memberships_organizationId_ssoIssuer_ssoSubjec_key" ON "organization_memberships"("organizationId", "ssoIssuer", "ssoSubject");

-- CreateIndex
CREATE INDEX "spaces_organizationId_idx" ON "spaces"("organizationId");

-- AddForeignKey
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
