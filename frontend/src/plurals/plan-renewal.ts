import { msg, str } from "@lit/localize";

import type { BillingInterval } from "@/types/billing";
import localize from "@/utils/localize";
import { pluralize } from "@/utils/pluralize";

export const planRenewalLabel = (
  { interval, count }: BillingInterval,
  renewal_date: string,
) => {
  const count_label = localize.number(count);

  if (interval === "day") {
    return pluralize(count, {
      zero: "",
      one: msg(str`Your plan is billed daily and renews on ${renewal_date}.`, {
        desc: "Plan renewal: billed every day, including the renewal date, e.g. 'Your plan is billed daily and renews on X.'",
        id: "plan_renewal.days.plural.one",
      }),
      two: msg(
        str`Your plan is billed every 2 days and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every two days, including the renewal date",
          id: "plan_renewal.days.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} days and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every few days, including the renewal date",
          id: "plan_renewal.days.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} days and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed a large number of days, including the renewal date",
          id: "plan_renewal.days.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} days and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed any other number of days, including the renewal date",
          id: "plan_renewal.days.plural.other",
        },
      ),
    });
  }

  if (interval === "week") {
    return pluralize(count, {
      zero: "",
      one: msg(str`Your plan is billed weekly and renews on ${renewal_date}.`, {
        desc: "Plan renewal: billed every week, including the renewal date, e.g. 'Your plan is billed weekly and renews on X.'",
        id: "plan_renewal.weeks.plural.one",
      }),
      two: msg(
        str`Your plan is billed every 2 weeks and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every two weeks, including the renewal date, e.g. '... billed every 2 weeks ...' or '... billed biweekly ...'",
          id: "plan_renewal.weeks.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} weeks and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every few weeks, including the renewal date",
          id: "plan_renewal.weeks.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} weeks and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed a large number of weeks, including the renewal date",
          id: "plan_renewal.weeks.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} weeks and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed any other number of weeks, including the renewal date",
          id: "plan_renewal.weeks.plural.other",
        },
      ),
    });
  }

  if (interval === "month") {
    return pluralize(count, {
      zero: "",
      one: msg(
        str`Your plan is billed monthly and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every month, including the renewal date, e.g. 'Your plan is billed monthly and renews on X.'",
          id: "plan_renewal.months.plural.one",
        },
      ),
      two: msg(
        str`Your plan is billed every 2 months and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every two months, including the renewal date",
          id: "plan_renewal.months.plural.two",
        },
      ),
      few: msg(
        str`Your plan is billed every ${count_label} months and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed every few months, including the renewal date",
          id: "plan_renewal.months.plural.few",
        },
      ),
      many: msg(
        str`Your plan is billed every ${count_label} months and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed a large number of months, including the renewal date",
          id: "plan_renewal.months.plural.many",
        },
      ),
      other: msg(
        str`Your plan is billed every ${count_label} months and renews on ${renewal_date}.`,
        {
          desc: "Plan renewal: billed any other number of months, including the renewal date",
          id: "plan_renewal.months.plural.other",
        },
      ),
    });
  }

  return pluralize(count, {
    zero: "",
    one: msg(str`Your plan is billed annually and renews on ${renewal_date}.`, {
      desc: "Plan renewal: billed every year, including the renewal date, e.g. 'Your plan is billed annually and renews on X.'",
      id: "plan_renewal.years.plural.one",
    }),
    two: msg(
      str`Your plan is billed every 2 years and renews on ${renewal_date}.`,
      {
        desc: "Plan renewal: billed every two years, including the renewal date",
        id: "plan_renewal.years.plural.two",
      },
    ),
    few: msg(
      str`Your plan is billed every ${count_label} years and renews on ${renewal_date}.`,
      {
        desc: "Plan renewal: billed every few years, including the renewal date",
        id: "plan_renewal.years.plural.few",
      },
    ),
    many: msg(
      str`Your plan is billed every ${count_label} years and renews on ${renewal_date}.`,
      {
        desc: "Plan renewal: billed a large number of years, including the renewal date",
        id: "plan_renewal.years.plural.many",
      },
    ),
    other: msg(
      str`Your plan is billed every ${count_label} years and renews on ${renewal_date}.`,
      {
        desc: "Plan renewal: billed any other number of years, including the renewal date",
        id: "plan_renewal.years.plural.other",
      },
    ),
  });
};
