DELETE FROM "skills"
WHERE "slug" IN ('fix-bug', 'prd-designer', 'gitlab', 'jenkins')
  AND "source" = 'internal'
  AND "userId" IS NULL;
