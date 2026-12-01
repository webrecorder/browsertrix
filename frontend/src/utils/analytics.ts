/**
 * Custom tracking for analytics.
 *
 * Any third-party analytics script will need to have been made
 * available through the `extra.js` injected by the server.
 */

import type { ValueOf } from "type-fest";

import { AnalyticsTrackEvent } from "../trackEvents";

import type { ResourceName } from "@/pages/org";
import type { ArchivedItem } from "@/types/crawler";

export const FeatureName = {
  workflow: "Crawl Workflow",
  upload: "Upload",
  collection: "Collection",
  "browser-profile": "Browser Profile",
} as const satisfies Record<ResourceName, string>;

export type AnalyticsTrackProps = {
  org_slug?: string | null;
  logged_in?: boolean;
  trialing?: boolean;
  has_usage?: boolean;
  collection_slug?: string;
  section?: string;
  completed_onboarding_step?: string;
  feature_name?: ValueOf<typeof FeatureName>;
  bulk_action_type?: "Delete" | "Add to collection";
  item_type?: ArchivedItem["type"];
  with_qa_analysis?: boolean;
};

declare global {
  interface Window {
    btrixEvent?: (
      event: string,
      extra?: { props?: AnalyticsTrackProps },
    ) => void;
  }
}

export function track(
  event: `${AnalyticsTrackEvent}`,
  props?: AnalyticsTrackProps,
) {
  if (!window.btrixEvent) {
    return;
  }

  try {
    window.btrixEvent(event, { props });
  } catch (err) {
    console.debug(err);
  }
}

export function pageView(props?: AnalyticsTrackProps) {
  track(AnalyticsTrackEvent.PageView, props);
}
