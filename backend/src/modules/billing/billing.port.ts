/**
 * Phase 2 boundary: SaaS subscriptions. `subscription_plans` is platform-wide;
 * `subscriptions` belongs to a clinic, which may read but never write it (RLS).
 * Payment provider webhooks should update subscriptions in platform scope.
 */
export const ENTITLEMENTS = Symbol('ENTITLEMENTS');

export interface Entitlements {
  /** Limits of the clinic's current plan. */
  limitsFor(tenantId: string): Promise<{ maxBranches: number | null; maxStaff: number | null; maxDoctors: number | null }>;
}
