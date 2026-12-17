import { localized, msg, str } from "@lit/localize";
import { Task } from "@lit/task";
import clsx from "clsx";
import { css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { choose } from "lit/directives/choose.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { when } from "lit/directives/when.js";
import startCase from "lodash/fp/startCase";

import { BtrixElement } from "@/classes/BtrixElement";
import {
  hasExecutionMinuteQuota,
  hasStorageQuota,
} from "@/features/meters/has-quotas";
import { columns } from "@/layouts/columns";
import { pluralOfConcurrentCrawls } from "@/plurals/concurrent-crawls";
import { pluralOfPages } from "@/plurals/pages";
import { planCancellationLabel } from "@/plurals/plan-cancellation";
import { planRenewalLabel } from "@/plurals/plan-renewal";
import { SubscriptionStatus, type BillingPortal } from "@/types/billing";
import type { Metrics, OrgData, OrgQuotas } from "@/types/org";
import { humanizeExecutionSeconds } from "@/utils/executionTimeFormatter";
import {
  completeOnboardingStep,
  OnboardingStep,
} from "@/utils/onboarding/onboardingEvents";
import { isTrialing } from "@/utils/orgs";
import { tw } from "@/utils/tailwind";

const linkClassList = tw`text-primary transition-colors hover:text-primary-600`;
const manageLinkClasslist = clsx(
  linkClassList,
  tw`flex cursor-pointer items-center gap-2 py-2 text-sm font-semibold leading-none`,
);

function getPlanName(planId: string) {
  switch (planId) {
    case "starter":
      return msg("Starter");

    case "standard":
      return msg("Standard");

    case "plus":
      return msg("Plus");

    default:
      return startCase(planId);
  }
}

@customElement("btrix-org-settings-billing")
@localized()
export class OrgSettingsBilling extends BtrixElement {
  static styles = css`
    .form-label {
      font-size: var(--sl-input-label-font-size-small);
    }
  `;

  @property({ type: String, noAccessor: true })
  salesEmail?: string;

  get portalUrlLabel() {
    const subscription = this.org?.subscription;

    if (!subscription) return;

    let label = msg("Manage Subscription");

    switch (subscription.status) {
      case SubscriptionStatus.TrialingCanceled: {
        label = msg("Subscribe Now");
        break;
      }
      case SubscriptionStatus.PausedPaymentFailed: {
        label = msg("Update Billing");
        break;
      }
      case SubscriptionStatus.Cancelled: {
        label = msg("Choose Plan");
        break;
      }
      default:
        break;
    }

    return label;
  }

  private readonly portalUrl = new Task(this, {
    task: async ([appState]) => {
      if (!this.env.billingEnabled || !appState.org?.subscription) return;

      try {
        const { portalUrl } = await this.getPortalUrl();

        completeOnboardingStep(OnboardingStep.ReviewPlan);

        if (portalUrl) {
          return portalUrl;
        } else {
          throw new Error("Missing portalUrl");
        }
      } catch (e) {
        console.debug(e);

        throw new Error(
          msg("Sorry, couldn’t retrieve current plan at this time."),
        );
      }
    },
    args: () => [this.appState] as const,
  });

  private readonly metrics = new Task(this, {
    task: async ([orgId]) => {
      const metrics = await this.api.fetch<Metrics | undefined>(
        `/orgs/${orgId}/metrics`,
      );
      if (!metrics) {
        throw new Error("Missing metrics");
      }

      return metrics;
    },
    args: () => [this.orgId] as const,
  });

  render() {
    const portal_url_label = this.portalUrlLabel;
    const manageSubscriptionMessage = msg(
      str`Click “${portal_url_label}” to view plan details, payment methods, and billing information.`,
    );

    const meterPendingExecutionTime = html`
      <sl-skeleton class="mb-2 mt-[9px] h-4 w-24"></sl-skeleton>
      <sl-skeleton class="mb-9 h-4"></sl-skeleton>
    `;

    const meterPendingStorage = html`
      <sl-skeleton class="mb-2 mt-[9px] h-4 w-24"></sl-skeleton>
      <sl-skeleton class="mb-12 h-4"></sl-skeleton>
    `;

    const org_name = this.userOrg?.name;
    const sales_email = this.salesEmail;

    return html`
      <section class="-mt-5">
        ${columns([
          [
            html`
              <div class="mt-5 rounded-lg border px-4">
                <div
                  class="mb-3 flex items-center justify-between border-b py-2 flex-wrap"
                >
                  <div
                    class="flex items-center gap-2 text-base font-semibold leading-none"
                  >
                    ${when(
                      this.org,
                      (org) => this.renderSubscriptionDetails(org.subscription),
                      () => html` <sl-skeleton></sl-skeleton> `,
                    )}
                  </div>
                  ${when(
                    this.org,
                    (org) =>
                      org.subscription
                        ? this.renderPortalLink()
                        : this.salesEmail
                          ? this.renderContactSalesLink(this.salesEmail)
                          : nothing,
                    () => html` <sl-skeleton></sl-skeleton> `,
                  )}
                </div>
                ${when(
                  this.org,
                  (org) => {
                    if (!org.subscription?.futureCancelDate) {
                      return nothing;
                    }

                    const future_cancel_date = this.localize.date(
                      org.subscription.futureCancelDate,
                      {
                        month: "long",
                        day: "numeric",
                        year: "numeric",
                      },
                    );

                    const message = (text: string, detail?: string) => html`
                      <div class="font-medium text-neutral-700 leading-4">
                        ${text}
                      </div>
                      ${when(
                        detail,
                        () => html`<div class="text-xs mt-1">${detail}</div>`,
                      )}
                    `;
                    const trialMessage = (detail?: string) =>
                      message(
                        msg(str`Free trial ends ${future_cancel_date}`),
                        detail,
                      );

                    return html`
                      <div
                        class="mb-3 flex gap-2 border-b pb-3 text-neutral-500"
                      >
                        <sl-icon
                          name="info-circle"
                          class="size-4 flex-shrink-0"
                        ></sl-icon>
                        <div>
                          ${choose(
                            org.subscription.status,
                            [
                              [
                                SubscriptionStatus.Trialing,
                                () =>
                                  trialMessage(
                                    msg(
                                      "Your subscription will automatically continue",
                                    ),
                                  ),
                              ],
                              [
                                SubscriptionStatus.TrialingCanceled,
                                () =>
                                  trialMessage(
                                    msg("Subscribe to keep your account"),
                                  ),
                              ],
                            ],
                            () =>
                              message(
                                msg(
                                  str`Your plan will be canceled on ${future_cancel_date}`,
                                ),
                                msg("Reactivate plan to keep your account"),
                              ),
                          )}
                        </div>
                      </div>
                    `;
                  },
                  () => html` <sl-skeleton></sl-skeleton> `,
                )}
                ${when(this.org?.subscription?.renewalDate, (renewalDate) => {
                  const subscription = this.org!.subscription!;

                  if (
                    subscription.status === SubscriptionStatus.TrialingCanceled
                  ) {
                    return nothing;
                  }

                  const renewal_date = this.localize.date(renewalDate, {
                    dateStyle: "medium",
                  });
                  const label =
                    isTrialing(this.org) &&
                    renewalDate === subscription.futureCancelDate
                      ? msg(str`Your paid plan starts on ${renewal_date}`)
                      : subscription.futureCancelDate
                        ? planCancellationLabel(
                            subscription.billingInterval,
                            this.localize.date(subscription.futureCancelDate, {
                              dateStyle: "medium",
                            }),
                          )
                        : planRenewalLabel(
                            subscription.billingInterval,
                            renewal_date,
                          );

                  return html`
                    <div
                      class="mb-3 flex items-center gap-2 border-b pb-3 text-neutral-500"
                    >
                      <sl-icon
                        name="arrow-repeat"
                        class="size-4 flex-shrink-0"
                      ></sl-icon>
                      <div class="font-medium text-neutral-700">${label}</div>
                    </div>
                  `;
                })}
                <h5 class="mb-2 mt-4 text-xs leading-none text-neutral-500">
                  ${this.org && this.org.quotas.planExecMinutes > 0
                    ? msg("Plan quota")
                    : msg("Monthly quota")}
                </h5>
                ${when(
                  this.org,
                  (org) => this.renderMonthlyQuotas(org.quotas),
                  () =>
                    html` <sl-skeleton class="mb-2"></sl-skeleton>
                      <sl-skeleton class="mb-2"></sl-skeleton>
                      <sl-skeleton class="mb-2"></sl-skeleton>
                      <sl-skeleton class="mb-2"></sl-skeleton>`,
                )}
                ${when(
                  this.org?.quotas.extraExecMinutes ||
                    this.org?.quotas.giftedExecMinutes,
                  () =>
                    html` <h5
                        class="mb-2 mt-4 text-xs leading-none text-neutral-500"
                      >
                        ${msg("Add-ons")}
                      </h5>
                      ${this.renderExtraQuotas(this.org!.quotas)}`,
                )}
                ${when(
                  this.env.billingEnabled,
                  () =>
                    html`<btrix-org-settings-billing-addon-link
                      class="mt-3 flex items-center border-t py-2"
                    ></btrix-org-settings-billing-addon-link>`,
                )}
              </div>
            `,
            html`
              <p class="mb-3 leading-normal">
                ${msg(
                  "Subscription status, features, and add-ons, if applicable.",
                )}
              </p>
              ${when(this.org, (org) =>
                org.subscription
                  ? html` <p class="mb-3 leading-normal">
                        ${choose(
                          org.subscription.status,
                          [
                            [
                              SubscriptionStatus.Trialing,
                              () => [
                                manageSubscriptionMessage,
                                html`<br /><br />`,
                                msg(
                                  "You also have the ability to cancel your trial or permanently delete your account from the subscription portal.",
                                ),
                              ],
                            ],
                            [
                              SubscriptionStatus.TrialingCanceled,
                              () => [
                                msg(
                                  str`To continue using Browsertrix at the end of your trial, click “${portal_url_label}”.`,
                                ),
                              ],
                            ],
                          ],
                          () => [manageSubscriptionMessage],
                        )}
                      </p>
                      ${this.salesEmail
                        ? html`<p class="leading-normal">
                            ${msg(
                              html`To upgrade to Pro, contact us at
                                <a
                                  class=${linkClassList}
                                  href=${`mailto:${sales_email}?subject=${msg(str`Upgrade Browsertrix plan (${org_name})`)}`}
                                  rel="noopener noreferrer nofollow"
                                  >${sales_email}</a
                                >.`,
                            )}
                          </p>`
                        : nothing}`
                  : html`<p class="leading-normal">
                      ${this.salesEmail
                        ? msg(
                            str`Contact us at ${sales_email} to make changes to your plan.`,
                          )
                        : msg(
                            str`Contact your Browsertrix host administrator to make changes to your plan.`,
                          )}
                    </p>`,
              )}
            `,
          ],
        ])}
      </section>
      <section class="mt-7">
        <header>
          <h3 class="mb-2 text-lg font-medium">${msg("Usage")}</h3>
        </header>

        <h4 class="mb-2 mt-4 text-xs leading-none text-neutral-500">
          ${msg("Execution time")}
        </h4>
        ${when(
          hasExecutionMinuteQuota(this.org),
          () =>
            this.metrics.render({
              initial: () => meterPendingExecutionTime,
              complete: (metrics) =>
                html` <btrix-execution-minute-meter
                  .metrics=${metrics}
                ></btrix-execution-minute-meter>`,
              pending: () => meterPendingExecutionTime,
            }),
          () => {
            if (!this.org?.crawlExecSeconds)
              return html`<sl-skeleton class="w-36"></sl-skeleton>`;

            const now = new Date();
            const currentYear = now.getFullYear();
            const currentMonth = String(now.getUTCMonth() + 1).padStart(2, "0");
            const currentPeriod = `${currentYear}-${currentMonth}`;

            const minutes_used = html`<span class="font-semibold text-black"
              >${humanizeExecutionSeconds(
                this.org.crawlExecSeconds[currentPeriod] || 0,
              )}</span
            >`;
            return html`<span class="text-neutral-500"
              >${msg(html`${minutes_used} this month`)}</span
            >`;
          },
        )}
        <h4 class="mb-2 mt-4 text-xs leading-none text-neutral-500">
          ${msg("Storage")}
        </h4>
        ${when(
          hasStorageQuota(this.org),
          () =>
            this.metrics.render({
              initial: () => meterPendingStorage,
              complete: (metrics) =>
                when(
                  metrics.storageQuotaBytes,
                  () =>
                    html` <btrix-storage-meter
                      .metrics=${metrics}
                    ></btrix-storage-meter>`,
                ),
              pending: () => meterPendingStorage,
            }),
          () => {
            if (!this.org?.bytesStored)
              return html`<sl-skeleton class="w-16"></sl-skeleton>`;

            const bytesUsed = this.localize.bytes(this.org.bytesStored);
            return html`<div class="font-semibold">${bytesUsed}</div>`;
          },
        )}
      </section>
      <section class="mt-7">
        <header>
          <h3 class="mb-2 text-lg font-medium">${msg("Usage History")}</h3>
        </header>
        ${when(
          this.org,
          () => html` <btrix-usage-history-table></btrix-usage-history-table> `,
          () =>
            html`<div class="flex justify-center rounded border p-5 text-xl">
              <sl-spinner></sl-spinner>
            </div>`,
        )}
      </section>
    `;
  }

  private getPlanName(planId: string) {
    if (planId.endsWith("-yearly")) {
      const name = getPlanName(planId.replace("-yearly", ""));

      return `${name} (${msg("Annual")})`;
    }

    return getPlanName(planId);
  }

  private readonly renderSubscriptionDetails = (
    subscription: OrgData["subscription"],
  ) => {
    let tierLabel;
    let statusLabel;

    if (subscription) {
      tierLabel = html`
        <sl-icon class="text-neutral-500" name="nut"></sl-icon>
        ${this.getPlanName(subscription.planId)}
      `;

      switch (subscription.status) {
        case SubscriptionStatus.Active: {
          statusLabel = html`
            <span class="text-success-700">${msg("Active")}</span>
          `;
          break;
        }
        case SubscriptionStatus.TrialingCanceled:
        case SubscriptionStatus.Trialing: {
          statusLabel = html`
            <span class="text-success-700">${msg("Free Trial")}</span>
          `;
          break;
        }
        case SubscriptionStatus.PausedPaymentFailed: {
          statusLabel = html`
            <span class="text-danger">${msg("Paused, payment failed")}</span>
          `;
          break;
        }
        case SubscriptionStatus.Cancelled: {
          statusLabel = html`
            <span class="text-danger">${msg("Canceled")}</span>
          `;
          break;
        }
        default:
          break;
      }
    } else {
      tierLabel = html`
        <sl-icon class="text-neutral-500" name="rocket-takeoff"></sl-icon>
        ${msg("Pro")}
      `;
    }

    return html`${tierLabel}${statusLabel
      ? html`<hr class="h-6 border-l" aria-orientation="vertical" />
          <span class="text-sm font-medium">${statusLabel}</span>`
      : nothing}`;
  };

  private readonly renderMonthlyQuotas = (quotas: OrgQuotas) => {
    const usesPlanPool = quotas.planExecMinutes > 0;
    const subscription = this.org?.subscription;
    const isTrial = isTrialing(this.org);
    const isCanceling = Boolean(subscription?.futureCancelDate) && !isTrial;
    const resetDate = isTrial
      ? (subscription?.futureCancelDate ?? subscription?.renewalDate)
      : subscription?.renewalDate;
    const reset_date =
      resetDate &&
      this.localize.date(resetDate, {
        dateStyle: "medium",
      });
    const max_exec_minutes_per_month = this.localize.number(
      quotas.maxExecMinutesPerMonth,
      {
        style: "unit",
        unit: "minute",
        unitDisplay: "long",
      },
    );
    const plan_exec_minutes = this.localize.number(quotas.planExecMinutes, {
      style: "unit",
      unit: "minute",
      unitDisplay: "long",
    });
    const planExecTime = msg(str`${plan_exec_minutes} of execution time`);
    const pages_per_crawl =
      (quotas.maxPagesPerCrawl && pluralOfPages(quotas.maxPagesPerCrawl)) ||
      msg("Unlimited pages");
    const maxConcurrentCrawls =
      quotas.maxConcurrentCrawls &&
      pluralOfConcurrentCrawls(quotas.maxConcurrentCrawls);
    const storage_bytes_text = this.localize.bytes(quotas.storageQuota);

    return html`
      <ul class="leading-relaxed text-neutral-700">
        <li>
          ${usesPlanPool
            ? isCanceling
              ? planExecTime
              : reset_date
                ? msg(
                    str`${plan_exec_minutes} of execution time – resets on ${reset_date}`,
                  )
                : msg(
                    str`${plan_exec_minutes} of execution time – resets on renewal`,
                  )
            : hasExecutionMinuteQuota(this.org)
              ? msg(
                  str`${max_exec_minutes_per_month} of execution time per calendar month`,
                )
              : msg("Unlimited execution time")}
        </li>
        <li>
          ${quotas.storageQuota
            ? msg(str`${storage_bytes_text} of disk space`)
            : msg("Unlimited disk space")}
        </li>
        <li>${msg(str`${pages_per_crawl} per crawl`)}</li>
        <li>${maxConcurrentCrawls || msg("Unlimited concurrent crawls")}</li>
      </ul>
    `;
  };

  private readonly renderExtraQuotas = (quotas: OrgQuotas) => {
    const extra_exec_minutes = quotas.extraExecMinutes
      ? this.localize.number(quotas.extraExecMinutes, {
          style: "unit",
          unit: "minute",
          unitDisplay: "long",
        })
      : null;

    const gifted_exec_minutes = quotas.giftedExecMinutes
      ? this.localize.number(quotas.giftedExecMinutes, {
          style: "unit",
          unit: "minute",
          unitDisplay: "long",
        })
      : null;

    return html`
      <ul class="leading-relaxed text-neutral-700">
        ${extra_exec_minutes &&
        html`<li>
          ${msg(str`${extra_exec_minutes} of add-on execution time`)}
        </li>`}
        ${gifted_exec_minutes &&
        html`<li>
          ${msg(str`${gifted_exec_minutes} of gifted execution time`)}
        </li>`}
      </ul>
    `;
  };

  private renderPortalLink() {
    return html`
      <a
        class=${manageLinkClasslist}
        href=${ifDefined(this.portalUrl.value)}
        rel="noreferrer noopener"
        @click=${async (e: MouseEvent) => {
          e.preventDefault();

          // Navigate to freshest portal URL
          try {
            await this.portalUrl.run();

            if (this.portalUrl.value) {
              window.location.href = this.portalUrl.value;
            }
          } catch (e) {
            console.debug(e);
          }
        }}
      >
        ${this.portalUrlLabel}
        <sl-icon name="arrow-right"></sl-icon>
      </a>
    `;
  }

  private renderContactSalesLink(salesEmail: string) {
    const org_name = this.userOrg?.name;
    return html`
      <a
        class=${manageLinkClasslist}
        href=${`mailto:${salesEmail}?subject=${msg(str`Pro plan change request (${org_name})`)}`}
        rel="noopener noreferrer nofollow"
      >
        <sl-icon name="envelope"></sl-icon>
        ${msg("Contact Sales")}
      </a>
    `;
  }

  private async getPortalUrl() {
    return this.api.fetch<BillingPortal>(`/orgs/${this.orgId}/billing-portal`);
  }
}
