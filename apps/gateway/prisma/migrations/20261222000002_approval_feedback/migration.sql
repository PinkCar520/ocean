-- A8: deny feedback on approvals (cloud card + external CLI approval).
ALTER TABLE "run_approvals" ADD COLUMN "feedback" TEXT;
