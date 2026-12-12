ALTER TABLE "auth_codes"
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "redirectUri" TEXT,
  ADD COLUMN "codeChallenge" TEXT;

CREATE UNIQUE INDEX "auth_codes_requestId_key" ON "auth_codes"("requestId");
