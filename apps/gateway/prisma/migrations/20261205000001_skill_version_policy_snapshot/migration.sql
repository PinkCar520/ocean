-- Historical versions retain NULL: their original execution policy is unknown.
ALTER TABLE "skill_versions" ADD COLUMN "snapshot" JSONB;
