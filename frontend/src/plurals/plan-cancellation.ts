import { msg, str } from "@lit/localize";

import type { BillingInterval } from "@/types/billing";
import localize from "@/utils/localize";
import { pluralize } from "@/utils/pluralize";

/**
 * Returns a localized sentence describing a plan's billing cadence and
 * cancellation date, e.g.
 * "Your plan is billed monthly and will be canceled on March 1."
 */
export const planCancellationLabel = (
  { interval, count }: BillingInterval,
  cancel_date: string,
) => {
  const count_label = localize.number(count);

  if (interval === "day") {
    return pluralize(count, {
      zero: "",
      one: msg(
        str`Your plan is billed daily and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every day, including the cancellation date, e.g. 'Your plan is billed daily and will be canceled on X.'",
          id: "plan_cancellation.days.plural.one",
        },
      ),
      two: msg(
        str`Your plan is billed every 2 days and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every two days, including the cancellation date",
          id: "plan_cancellation.days.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} days and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every few days, including the cancellation date",
          id: "plan_cancellation.days.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} days and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed a large number of days, including the cancellation date",
          id: "plan_cancellation.days.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} days and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed any other number of days, including the cancellation date",
          id: "plan_cancellation.days.plural.other",
        },
      ),
    });
  }

  if (interval === "week") {
    return pluralize(count, {
      zero: "",
      one: msg(
        str`Your plan is billed weekly and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every week, including the cancellation date, e.g. 'Your plan is billed weekly and will be canceled on X.'",
          id: "plan_cancellation.weeks.plural.one",
        },
      ),
      two: msg(
        str`Your plan is billed every 2 weeks and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every two weeks, including the cancellation date, e.g. '... billed every 2 weeks ...' or '... billed biweekly ...'",
          id: "plan_cancellation.weeks.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} weeks and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every few weeks, including the cancellation date",
          id: "plan_cancellation.weeks.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} weeks and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed a large number of weeks, including the cancellation date",
          id: "plan_cancellation.weeks.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} weeks and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed any other number of weeks, including the cancellation date",
          id: "plan_cancellation.weeks.plural.other",
        },
      ),
    });
  }

  if (interval === "month") {
    return pluralize(count, {
      zero: "",
      one: msg(
        str`Your plan is billed monthly and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every month, including the cancellation date, e.g. 'Your plan is billed monthly and will be canceled on X.'",
          id: "plan_cancellation.months.plural.one",
        },
      ),
      two: msg(
        str`Your plan is billed every 2 months and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every two months, including the cancellation date",
          id: "plan_cancellation.months.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} months and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed every few months, including the cancellation date",
          id: "plan_cancellation.months.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} months and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed a large number of months, including the cancellation date",
          id: "plan_cancellation.months.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} months and will be canceled on ${cancel_date}.`,
        {
          desc: "Plan cancellation: billed any other number of months, including the cancellation date",
          id: "plan_cancellation.months.plural.other",
        },
      ),
    });
  }

  return pluralize(count, {
    zero: "",
    one: msg(
      str`Your plan is billed annually and will be canceled on ${cancel_date}.`,
      {
        desc: "Plan cancellation: billed every year, including the cancellation date, e.g. 'Your plan is billed annually and will be canceled on X.'",
        id: "plan_cancellation.years.plural.one",
      },
    ),
    two: msg(
      str`Your plan is billed every 2 years and will be canceled on ${cancel_date}.`,
      {
        desc: "Plan cancellation: billed every two years, including the cancellation date",
        id: "plan_cancellation.years.plural.two",
      },
    ),
    few: msg(
      str`Your plan is billed every ${count_label} years and will be canceled on ${cancel_date}.`,
      {
        desc: "Plan cancellation: billed every few years, including the cancellation date",
        id: "plan_cancellation.years.plural.few",
      },
    ),
    many: msg(
      str`Your plan is billed every ${count_label} years and will be canceled on ${cancel_date}.`,
      {
        desc: "Plan cancellation: billed a large number of years, including the cancellation date",
        id: "plan_cancellation.years.plural.many",
      },
    ),
    other: msg(
      str`Your plan is billed every ${count_label} years and will be canceled on ${cancel_date}.`,
      {
        desc: "Plan cancellation: billed any other number of years, including the cancellation date",
        id: "plan_cancellation.years.plural.other",
      },
    ),
  });
};
