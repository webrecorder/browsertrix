import { msg, str } from "@lit/localize";

import localize from "@/utils/localize";
import { pluralize } from "@/utils/pluralize";

export const pluralOfConcurrentCrawls = (number: number) => {
  const count = localize.number(number);
  return pluralize(number, {
    zero: msg("0 concurrent crawls", {
      desc: "plural form of 'X concurrent crawls' for zero concurrent crawls",
      id: "concurrent_crawls_with_num.plural.zero",
    }),
    one: msg("1 concurrent crawl", {
      desc: "plural form of 'X concurrent crawls' for one concurrent crawl",
      id: "concurrent_crawls_with_num.plural.one",
    }),
    two: msg("2 concurrent crawls", {
      desc: "plural form of 'X concurrent crawls' for two concurrent crawls",
      id: "concurrent_crawls_with_num.plural.two",
    }),
    few: msg(str`${count} concurrent crawls`, {
      desc: "plural form of 'X concurrent crawls' for few concurrent crawls",
      id: "concurrent_crawls_with_num.plural.few",
    }),
    many: msg(str`${count} concurrent crawls`, {
      desc: "plural form of 'X concurrent crawls' for many concurrent crawls",
      id: "concurrent_crawls_with_num.plural.many",
    }),
    other: msg(str`${count} concurrent crawls`, {
      desc: "plural form of 'X concurrent crawls' for other concurrent crawls",
      id: "concurrent_crawls_with_num.plural.other",
    }),
  });
};
