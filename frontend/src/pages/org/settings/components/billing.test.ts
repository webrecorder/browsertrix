import { expect, fixture } from "@open-wc/testing";
import { html } from "lit";
import { restore, stub } from "sinon";

import "./billing";

import type { OrgSettingsBilling } from "./billing";

import orgMock from "@/__mocks__/api/orgs/[id]";
import { APIController } from "@/controllers/api";
import { SubscriptionStatus } from "@/types/billing";
import type { OrgData } from "@/types/org";
import { AppStateService } from "@/utils/state";

function makeOrg({
  billingInterval,
  quotas,
  futureCancelDate = null,
  status = SubscriptionStatus.Active,
}: {
  billingInterval: NonNullable<OrgData["subscription"]>["billingInterval"];
  quotas: Partial<OrgData["quotas"]>;
  futureCancelDate?: string | null;
  status?: SubscriptionStatus;
}): OrgData {
  return {
    ...orgMock,
    quotas: {
      ...orgMock.quotas,
      ...quotas,
    },
    subscription: {
      subId: "storybook-subscription-id",
      planId: "starter",
      status,
      readOnlyOnCancel: false,
      futureCancelDate,
      renewalDate: "2027-06-01T00:00:00Z",
      billingInterval,
    },
  } as unknown as OrgData;
}

describe("btrix-org-settings-billing", () => {
  beforeEach(() => {
    AppStateService.resetAll();
    stub(APIController.prototype, "fetch").resolves({
      storageQuotaBytes: 0,
      storageUsedBytes: 0,
      storageUsedCrawls: 0,
      storageUsedFinishedCrawls: 0,
      storageUsedActiveCrawls: 0,
      storageUsedUploads: 0,
      storageUsedProfiles: 0,
      storageUsedSeedFiles: 0,
      storageUsedThumbnails: 0,
      storageUsedDedupeIndexes: 0,
      archivedItemCount: 0,
      crawlCount: 0,
      uploadCount: 0,
      pageCount: 0,
      crawlPageCount: 0,
      uploadPageCount: 0,
      profileCount: 0,
      workflowsRunningCount: 0,
      maxConcurrentCrawls: 0,
      workflowsQueuedCount: 0,
      collectionsCount: 0,
      publicCollectionsCount: 0,
    });
  });

  afterEach(() => {
    restore();
  });

  it("shows the billing interval and plan reset date", async () => {
    AppStateService.updateOrg(
      makeOrg({
        billingInterval: { interval: "month", count: 3 },
        quotas: {
          maxExecMinutesPerMonth: 0,
          planExecMinutes: 300,
          storageQuota: 0,
        },
      }),
    );

    const el = await fixture<OrgSettingsBilling>(
      html`<btrix-org-settings-billing></btrix-org-settings-billing>`,
    );
    await el.updateComplete;

    expect(el.shadowRoot!.textContent).to.include(
      "Your plan is billed every 3 months and renews on",
    );
    expect(el.shadowRoot!.textContent).to.include(
      "300 minutes of execution time – resets on",
    );
  });

  it("shows cancellation language for a plan scheduled to cancel", async () => {
    AppStateService.updateOrg(
      makeOrg({
        billingInterval: { interval: "month", count: 1 },
        futureCancelDate: "2027-05-01T00:00:00Z",
        quotas: {
          maxExecMinutesPerMonth: 0,
          planExecMinutes: 300,
          storageQuota: 0,
        },
      }),
    );

    const el = await fixture<OrgSettingsBilling>(
      html`<btrix-org-settings-billing></btrix-org-settings-billing>`,
    );
    await el.updateComplete;

    const text = el.shadowRoot!.textContent!;
    expect(text).to.include(
      "Your plan is billed monthly and will be canceled on",
    );
    expect(text).to.include("300 minutes of execution time");
    expect(text).to.not.include("300 minutes of execution time.");
    expect(text).to.not.include("renews on");
    expect(text).to.not.include("Resets");
  });

  it("shows a reset on the trial end date", async () => {
    AppStateService.updateOrg(
      makeOrg({
        billingInterval: { interval: "month", count: 1 },
        futureCancelDate: "2027-05-01T00:00:00Z",
        status: SubscriptionStatus.Trialing,
        quotas: {
          maxExecMinutesPerMonth: 0,
          planExecMinutes: 300,
          storageQuota: 0,
        },
      }),
    );

    const el = await fixture<OrgSettingsBilling>(
      html`<btrix-org-settings-billing></btrix-org-settings-billing>`,
    );
    await el.updateComplete;

    expect(el.shadowRoot!.textContent).to.include(
      "300 minutes of execution time – resets on May 1, 2027",
    );
  });

  it("shows calendar-month reset for legacy monthly execution quotas", async () => {
    AppStateService.updateOrg(
      makeOrg({
        billingInterval: { interval: "year", count: 1 },
        quotas: {
          maxExecMinutesPerMonth: 120,
          planExecMinutes: 0,
          storageQuota: 0,
        },
      }),
    );

    const el = await fixture<OrgSettingsBilling>(
      html`<btrix-org-settings-billing></btrix-org-settings-billing>`,
    );
    await el.updateComplete;

    expect(el.shadowRoot!.textContent).to.include(
      "Your plan is billed annually and renews on",
    );
    expect(el.shadowRoot!.textContent).to.include(
      "120 minutes of execution time per calendar month",
    );
  });
});
