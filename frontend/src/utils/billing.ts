import type { BillingInterval } from "@/types/billing";
import type { OrgData } from "@/types/org";

/**
 * Returns the interval at which an org's execution time quota resets.
 * Orgs with `maxExecMinutesPerMonth` set reset every calendar month regardless
 * of billing cycle; otherwise, quotas are tied to the billing interval.
 */
export function executionQuotaResetInterval(
  org: Pick<OrgData, "quotas" | "subscription">,
): BillingInterval | null {
  if (org.quotas.maxExecMinutesPerMonth) {
    return { interval: "month", count: 1 };
  }
  return org.subscription?.billingInterval ?? null;
}
