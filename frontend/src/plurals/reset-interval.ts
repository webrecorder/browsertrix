import { msg, str } from "@lit/localize";

import type { BillingInterval } from "@/types/billing";
import localize from "@/utils/localize";
import { pluralize } from "@/utils/pluralize";

export const resetIntervalLabel = ({ interval, count }: BillingInterval) => {
  const count_label = localize.number(count);

  if (interval === "day") {
    return pluralize(count, {
      zero: "",
      one: msg("Resets daily.", {
        desc: "Reset interval: every day, e.g. 'Resets daily.'",
        id: "reset_interval.days.plural.one",
      }),
      two: msg("Resets every 2 days.", {
        desc: "Reset interval: every two days",
        id: "reset_interval.days.plural.two",
      }),
      few: msg(str`Resets every ${count_label} days.`, {
        desc: "Reset interval: every few days",
        id: "reset_interval.days.plural.few",
      }),
      many: msg(str`Resets every ${count_label} days.`, {
        desc: "Reset interval: a large number of days",
        id: "reset_interval.days.plural.many",
      }),
      other: msg(str`Resets every ${count_label} days.`, {
        desc: "Reset interval: any other number of days",
        id: "reset_interval.days.plural.other",
      }),
    });
  }

  if (interval === "week") {
    return pluralize(count, {
      zero: "",
      one: msg("Resets weekly.", {
        desc: "Reset interval: every week, e.g. 'Resets weekly.'",
        id: "reset_interval.weeks.plural.one",
      }),
      two: msg("Resets every 2 weeks.", {
        desc: "Reset interval: every two weeks, e.g. 'Resets every 2 weeks.' or 'Resets biweekly.'",
        id: "reset_interval.weeks.plural.two",
      }),
      few: msg(str`Resets every ${count_label} weeks.`, {
        desc: "Reset interval: every few weeks",
        id: "reset_interval.weeks.plural.few",
      }),
      many: msg(str`Resets every ${count_label} weeks.`, {
        desc: "Reset interval: a large number of weeks",
        id: "reset_interval.weeks.plural.many",
      }),
      other: msg(str`Resets every ${count_label} weeks.`, {
        desc: "Reset interval: any other number of weeks",
        id: "reset_interval.weeks.plural.other",
      }),
    });
  }

  if (interval === "month") {
    return pluralize(count, {
      zero: "",
      one: msg("Resets monthly.", {
        desc: "Reset interval: every month, e.g. 'Resets monthly.'",
        id: "reset_interval.months.plural.one",
      }),
      two: msg("Resets every 2 months.", {
        desc: "Reset interval: every two months",
        id: "reset_interval.months.plural.two",
      }),
      few: msg(str`Resets every ${count_label} months.`, {
        desc: "Reset interval: every few months",
        id: "reset_interval.months.plural.few",
      }),
      many: msg(str`Resets every ${count_label} months.`, {
        desc: "Reset interval: a large number of months",
        id: "reset_interval.months.plural.many",
      }),
      other: msg(str`Resets every ${count_label} months.`, {
        desc: "Reset interval: any other number of months",
        id: "reset_interval.months.plural.other",
      }),
    });
  }

  return pluralize(count, {
    zero: "",
    one: msg("Resets annually.", {
      desc: "Reset interval: every year, e.g. 'Resets annually.'",
      id: "reset_interval.years.plural.one",
    }),
    two: msg("Resets every 2 years.", {
      desc: "Reset interval: every two years",
      id: "reset_interval.years.plural.two",
    }),
    few: msg(str`Resets every ${count_label} years.`, {
      desc: "Reset interval: every few years",
      id: "reset_interval.years.plural.few",
    }),
    many: msg(str`Resets every ${count_label} years.`, {
      desc: "Reset interval: a large number of years",
      id: "reset_interval.years.plural.many",
    }),
    other: msg(str`Resets every ${count_label} years.`, {
      desc: "Reset interval: any other number of years",
      id: "reset_interval.years.plural.other",
    }),
  });
};
