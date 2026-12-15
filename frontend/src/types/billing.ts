import { z } from "zod";

import { apiDateSchema } from "./api";

export enum SubscriptionStatus {
  Active = "active",
  Trialing = "trialing",
  TrialingCanceled = "trialing_canceled",
  PausedPaymentFailed = "paused_payment_failed",
  PaymentNeverMade = "payment_never_made",
  Cancelled = "cancelled",
}
export const subscriptionStatusSchema = z.nativeEnum(SubscriptionStatus);

export const billingIntervalSchema = z.object({
  interval: z.enum(["day", "week", "month", "year"]),
  count: z.number().int().positive(),
});
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

export const subscriptionSchema = z.object({
  status: subscriptionStatusSchema,
  planId: z.string(),
  readOnlyOnCancel: z.boolean(),
  futureCancelDate: apiDateSchema.nullable(),
  renewalDate: apiDateSchema.nullable().optional(),
  subId: z.string(),
  billingInterval: billingIntervalSchema,
});
export type Subscription = z.infer<typeof subscriptionSchema>;

export const billingPortalSchema = z.object({
  portalUrl: z.string().url(),
});
export type BillingPortal = z.infer<typeof billingPortalSchema>;
export const billingAddonCheckoutSchema = z.object({
  checkoutUrl: z.string().url(),
});
export type BillingAddonCheckout = z.infer<typeof billingAddonCheckoutSchema>;
