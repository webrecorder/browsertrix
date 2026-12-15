import { msg, str } from "@lit/localize";

import type { BillingInterval } from "@/types/billing";
import type { OrgData } from "@/types/org";
import localize from "@/utils/localize";

function durationForInterval({
  interval,
  count,
}: BillingInterval): Intl.DurationType {
  switch (interval) {
    case "day":
      return { days: count };
    case "week":
      return { weeks: count };
    case "month":
      return { months: count };
    case "year":
      return { years: count };
  }
}

/**
 * Returns a localized phrase describing the cadence of a billing interval,
 * e.g. "monthly", "annually", or "every 3 months".
 */
export function billingIntervalLabel({ interval, count }: BillingInterval) {
  if (count === 1) {
    switch (interval) {
      case "day":
        return msg("daily");
      case "week":
        return msg("weekly");
      case "month":
        return msg("monthly");
      case "year":
        return msg("annually");
    }
  }

  const duration = localize.duration(durationForInterval({ interval, count }), {
    style: "long",
  });
  return msg(str`every ${duration}`);
}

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
