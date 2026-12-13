-- Runs before `prisma db push` so an existing database keeps its data when the schema changes.
-- Every block checks first, so it is safe to run on a fresh or an already-migrated database.

-- 2026-12: GL account becomes free text; the requester picks direct/indirect and the first approver confirms.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'PurchaseOrder' AND column_name = 'glAccountId') THEN
    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "glAccount" TEXT;
    UPDATE "PurchaseOrder" p SET "glAccount" = g."number" || ' ' || g."name" FROM "GlAccount" g WHERE g."id" = p."glAccountId";
    ALTER TABLE "PurchaseOrder" ALTER COLUMN "glAccount" SET NOT NULL;

    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "requestedSpendType" TEXT;
    UPDATE "PurchaseOrder" SET "requestedSpendType" = "spendType";
    ALTER TABLE "PurchaseOrder" ALTER COLUMN "requestedSpendType" SET NOT NULL;
    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "requestedLegal" BOOLEAN NOT NULL DEFAULT false;
    UPDATE "PurchaseOrder" SET "requestedLegal" = "isLegal";
    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "classificationConfirmedById" TEXT;
    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "classificationConfirmedAt" TIMESTAMP(3);
    ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "classificationChanged" BOOLEAN NOT NULL DEFAULT false;
    -- Existing POs: the person who approved the first step is treated as having confirmed the classification.
    UPDATE "PurchaseOrder" p SET "classificationConfirmedById" = s."actedById", "classificationConfirmedAt" = s."actedAt"
      FROM "ApprovalStep" s
      WHERE s."poId" = p."id" AND s."revision" = 0 AND s."status" = 'APPROVED'
        AND s."seq" = (SELECT min(s2."seq") FROM "ApprovalStep" s2 WHERE s2."poId" = p."id" AND s2."revision" = 0);

    ALTER TABLE "PurchaseOrder" DROP CONSTRAINT IF EXISTS "PurchaseOrder_glAccountId_fkey";
    ALTER TABLE "PurchaseOrder" DROP COLUMN "glAccountId";
    DROP TABLE IF EXISTS "GlAccount";
  END IF;
END $$;

-- 2026-12: sites carry a business unit, and BU-level roles are tied to a BU.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'Site')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'Site' AND column_name = 'bu') THEN
    ALTER TABLE "Site" ADD COLUMN "bu" TEXT NOT NULL DEFAULT '';
    -- Both demo sites sit in the Industrial Process BU, so the existing BU officers keep covering them.
    UPDATE "Site" SET "bu" = 'Industrial Process';
    ALTER TABLE "RoleAssignment" ADD COLUMN IF NOT EXISTS "bu" TEXT;
    UPDATE "RoleAssignment" SET "bu" = 'Industrial Process' WHERE "role" IN ('BU_CFO', 'BU_PRESIDENT');
    ALTER TABLE "RoleChange" ADD COLUMN IF NOT EXISTS "bu" TEXT;
    UPDATE "RoleChange" SET "bu" = 'Industrial Process' WHERE "role" IN ('BU_CFO', 'BU_PRESIDENT');
  END IF;
END $$;

-- The role uniqueness rule now includes the BU. Swapping the index here keeps `db push` from
-- stopping on its data-loss warning (no rows are affected).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'RoleAssignment' AND column_name = 'bu') THEN
    DROP INDEX IF EXISTS "RoleAssignment_userId_role_siteId_key";
    CREATE UNIQUE INDEX IF NOT EXISTS "RoleAssignment_userId_role_siteId_bu_key" ON "RoleAssignment"("userId", "role", "siteId", "bu");
  END IF;
END $$;
