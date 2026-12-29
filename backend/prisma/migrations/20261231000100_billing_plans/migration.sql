-- Billing & Subscriptions: optional per-plan limits and descriptions.
-- NULL limit = unlimited (existing clinics without a subscription remain unrestricted).

ALTER TABLE "subscription_plans"
  ADD COLUMN "description" VARCHAR(300),
  ADD COLUMN "max_branches" INTEGER,
  ADD COLUMN "max_staff" INTEGER,
  ADD COLUMN "max_doctors" INTEGER;

ALTER TABLE "subscription_plans"
  ADD CONSTRAINT "subscription_plans_max_branches_positive"
    CHECK ("max_branches" IS NULL OR "max_branches" >= 1),
  ADD CONSTRAINT "subscription_plans_max_staff_positive"
    CHECK ("max_staff" IS NULL OR "max_staff" >= 1),
  ADD CONSTRAINT "subscription_plans_max_doctors_positive"
    CHECK ("max_doctors" IS NULL OR "max_doctors" >= 1);
