import { z } from "zod";

import { apiDateSchema } from "./api";
import { subscriptionSchema } from "./billing";
import { publicCollectionSchema } from "./collection";
import { featureFlagSchema } from "./featureFlags";

export const ORG_NAME_MAX_LENGTH = 50;
export const ORG_DESCRIPTION_MAX_LENGTH = 400;

export enum OrgReadOnlyReason {
  SubscriptionPaused = "subscriptionPaused",
  SubscriptionCancelled = "subscriptionCancelled",
}
export const orgReadOnlyReasonSchema = z.nativeEnum(OrgReadOnlyReason);

// From UserRole in backend
export enum AccessCode {
  superadmin = 100,
  viewer = 10,
  crawler = 20,
  owner = 40,
}
export const accessCodeSchema = z.nativeEnum(AccessCode);

export const orgQuotasSchema = z.object({
  extraExecMinutes: z.number(),
  extraStorageQuota: z.number(),
  giftedExecMinutes: z.number(),
  maxConcurrentCrawls: z.number(),
  /** @deprecated will be removed in favor of `planExecMinutes` */
  maxExecMinutesPerMonth: z.number(),
  maxPagesPerCrawl: z.number(),
  planExecMinutes: z.number(),
  storageQuota: z.number(),
});
export type OrgQuotas = z.infer<typeof orgQuotasSchema>;

/** `${4-digit year}-${2-digit month}` */
const YEAR_MONTH_REGEX = /^\d{4}-\d{2}$/;
export const yearMonthSchema = z.string().regex(YEAR_MONTH_REGEX);

export const crawlingDefaultsSchema = z.object({
  crawlTimeout: z.number().nullable(),
  maxCrawlSize: z.number().nullable(),
  pageLoadTimeout: z.number().nullable(),
  postLoadDelay: z.number().nullable(),
  behaviorTimeout: z.number().nullable(),
  pageExtraDelay: z.number().nullable(),
  blockAds: z.boolean().nullable(),
  profileid: z.string().nullable(),
  crawlerChannel: z.string().nullable(),
  proxyId: z.string().nullable(),
  lang: z.string().nullable(),
  userAgent: z.string().nullable(),
  exclude: z.array(z.string()),
  customBehaviors: z.array(z.string()),
  dedupeCollId: z.string().nullable(),
});
export type CrawlingDefaults = z.infer<typeof crawlingDefaultsSchema>;

export const orgDataSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  created: apiDateSchema.nullable(),
  slug: z.string(),
  default: z.boolean(),
  quotas: orgQuotasSchema,
  bytesStored: z.number(),
  bytesStoredCrawls: z.number(),
  bytesStoredFinishedCrawls: z.number(),
  bytesStoredActiveCrawls: z.number(),
  bytesStoredUploads: z.number(),
  bytesStoredProfiles: z.number(),
  bytesStoredSeedFiles: z.number(),
  bytesStoredThumbnails: z.number(),
  bytesStoredDedupeIndexes: z.number(),
  usage: z.record(yearMonthSchema, z.number()).nullable(),
  /* Actual total time used, including time to stop the crawl, gifted, and extra time */
  crawlExecSeconds: z.record(yearMonthSchema, z.number()).nullable().optional(),
  /* Total time within the monthly time quota */
  monthlyExecSeconds: z
    .record(yearMonthSchema, z.number())
    .nullable()
    .optional(),
  extraExecSeconds: z.record(yearMonthSchema, z.number()).nullable().optional(),
  planExecSeconds: z.record(yearMonthSchema, z.number()).nullable().optional(),
  giftedExecSeconds: z
    .record(yearMonthSchema, z.number())
    .nullable()
    .optional(),
  planExecSecondsAvailable: z.number(),
  extraExecSecondsAvailable: z.number(),
  giftedExecSecondsAvailable: z.number(),
  storageQuotaReached: z.boolean().optional(),
  execMinutesQuotaReached: z.boolean().optional(),
  users: z
    .record(
      z.object({
        role: accessCodeSchema,
        name: z.string(),
        email: z.string(),
      }),
    )
    .optional(),
  readOnly: z.boolean().nullable(),
  readOnlyReason: z.union([orgReadOnlyReasonSchema, z.string()]).nullable(),
  readOnlyOnCancel: z.boolean().optional(),
  subscription: subscriptionSchema.nullable(),
  crawlingDefaults: crawlingDefaultsSchema.nullable(),
  allowSharedProxies: z.boolean(),
  allowedProxies: z.array(z.string()),
  lastCrawlFinished: apiDateSchema.nullable(),
  enablePublicProfile: z.boolean(),
  publicDescription: z.string().nullable(),
  publicUrl: z.string().nullable(),
  featureFlags: z.record(featureFlagSchema, z.boolean()),
  note: z.string().nullable(),
});
export type OrgData = z.infer<typeof orgDataSchema>;

export const orgConfigSchema = z.unknown();
export type OrgConfig = z.infer<typeof orgConfigSchema>;

export const publicOrgCollectionsSchema = z.object({
  org: z.object({
    name: z.string(),
    description: z.string(),
    url: z.string(),
    verified: z.boolean(),
  }),
  collections: z.array(publicCollectionSchema),
});
export type PublicOrgCollections = z.infer<typeof publicOrgCollectionsSchema>;

export type Metrics = {
  storageUsedBytes: number;
  storageUsedCrawls: number;
  storageUsedFinishedCrawls: number;
  storageUsedActiveCrawls: number;
  storageUsedUploads: number;
  storageUsedProfiles: number;
  storageUsedSeedFiles: number;
  storageUsedThumbnails: number;
  storageUsedDedupeIndexes: number;
  storageQuotaBytes: number;
  archivedItemCount: number;
  crawlCount: number;
  uploadCount: number;
  pageCount: number;
  crawlPageCount: number;
  uploadPageCount: number;
  profileCount: number;
  workflowsRunningCount: number;
  maxConcurrentCrawls: number;
  workflowsQueuedCount: number;
  collectionsCount: number;
  publicCollectionsCount: number;
};
