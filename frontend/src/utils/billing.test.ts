import { expect } from "@open-wc/testing";

import { executionQuotaResetInterval } from "./billing";

import { SubscriptionStatus } from "@/types/billing";

describe("executionQuotaResetInterval", () => {
  const subscription = {
    status: SubscriptionStatus.Active,
    planId: "basic",
    readOnlyOnCancel: false,
    futureCancelDate: null,
    subId: "sub-1",
    billingInterval: { interval: "year" as const, count: 1 },
  };
  const baseQuotas = {
    extraExecMinutes: 0,
    giftedExecMinutes: 0,
    maxConcurrentCrawls: 1,
    maxExecMinutesPerMonth: 0,
    maxPagesPerCrawl: 0,
    planExecMinutes: 100,
    storageQuota: 0,
  };

  it("uses the subscription billing interval for plan pools", () => {
    expect(
      executionQuotaResetInterval({
        quotas: baseQuotas,
        subscription,
      }),
    ).to.deep.equal({ interval: "year", count: 1 });
  });

  it("uses a calendar month for legacy monthly quotas", () => {
    expect(
      executionQuotaResetInterval({
        quotas: { ...baseQuotas, maxExecMinutesPerMonth: 100 },
        subscription,
      }),
    ).to.deep.equal({ interval: "month", count: 1 });
  });
});
