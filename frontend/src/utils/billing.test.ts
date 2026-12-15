import { expect } from "@open-wc/testing";

import { billingIntervalLabel, executionQuotaResetInterval } from "./billing";

import { SubscriptionStatus } from "@/types/billing";

describe("billingIntervalLabel", () => {
  it("formats single-unit intervals", () => {
    expect(billingIntervalLabel({ interval: "day", count: 1 })).to.equal(
      "daily",
    );
    expect(billingIntervalLabel({ interval: "week", count: 1 })).to.equal(
      "weekly",
    );
    expect(billingIntervalLabel({ interval: "month", count: 1 })).to.equal(
      "monthly",
    );
    expect(billingIntervalLabel({ interval: "year", count: 1 })).to.equal(
      "annually",
    );
  });

  it("formats multi-unit intervals", () => {
    expect(billingIntervalLabel({ interval: "month", count: 3 })).to.equal(
      "every 3 months",
    );
    expect(billingIntervalLabel({ interval: "year", count: 2 })).to.equal(
      "every 2 years",
    );
  });
});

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
