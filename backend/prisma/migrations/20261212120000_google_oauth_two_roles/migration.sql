-- Migrate UserRole enum from (ADMIN, MANAGER, CASHIER, STOCK_CLERK) to (MANAGER, STAFF)
CREATE TYPE "user_role_new" AS ENUM ('MANAGER', 'STAFF');

ALTER TABLE "users"
  ALTER COLUMN "role" TYPE "user_role_new"
  USING (
    CASE
      WHEN "role"::text IN ('ADMIN', 'MANAGER') THEN 'MANAGER'::"user_role_new"
      ELSE 'STAFF'::"user_role_new"
    END
  );

DROP TYPE "user_role";
ALTER TYPE "user_role_new" RENAME TO "user_role";

-- Remove password_hash and add Google OAuth + invitation lifecycle fields
ALTER TABLE "users"
  DROP COLUMN "password_hash",
  ADD COLUMN "oauth_provider" VARCHAR(32),
  ADD COLUMN "oauth_subject" VARCHAR(255),
  ADD COLUMN "invited_by_id" UUID,
  ADD COLUMN "invited_at" TIMESTAMPTZ(6),
  ADD COLUMN "invite_expires_at" TIMESTAMPTZ(6),
  ADD COLUMN "invite_accepted_at" TIMESTAMPTZ(6);

ALTER TABLE "users"
  ADD CONSTRAINT "users_invited_by_id_fkey"
  FOREIGN KEY ("invited_by_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "users_invited_by_id_idx" ON "users"("invited_by_id");

CREATE UNIQUE INDEX "users_oauth_provider_subject_idx"
  ON "users" ("oauth_provider", "oauth_subject")
  WHERE "oauth_subject" IS NOT NULL;
