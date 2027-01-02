import { sql, relations } from "drizzle-orm";
import { pgTable, text, varchar, serial, integer, timestamp, boolean, decimal, json, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export * from "./models/auth";
export * from "./models/chat";
export * from "./colorUtils";
export {
  APPAREL_CHROMA_STYLE_BY_NAME,
  APPAREL_DARK_TIER_PROMPTS,
  NO_HOT_PINK_IN_DESIGN,
} from "./apparel-chroma-prompts";
import { APPAREL_CHROMA_STYLE_BY_NAME, APPAREL_DARK_TIER_PROMPTS } from "./apparel-chroma-prompts";
import { literalUserSlotSchema } from "./promptLayers";
import { QUOTES_PLACEHOLDER, QUOTES_TREATMENTS } from "./quotesStyle";
import {
  ART_STYLE_VERBATIM_PLACEHOLDER,
  MINIMAL_LINE_DECOR_STYLE,
  ONE_COLOR_PRINT_STYLE,
  PLAYFUL_CARTOON_STYLE,
  RETRO_SUNSET_STACK_STYLE,
  VINTAGE_PRINT_STYLE,
} from "./catalogArtStyles";
import type { CatalogueConceptGeneration } from "./catalogueConcept";
import type { ConceptBoardBrief } from "./conceptBoard";

// Customer table extending auth users with credits
export const customers = pgTable("customers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().unique(),
  credits: integer("credits").notNull().default(0),
  freeGenerationsUsed: integer("free_generations_used").notNull().default(0),
  totalGenerations: integer("total_generations").notNull().default(0),
  totalSpent: decimal("total_spent", { precision: 10, scale: 2 }).notNull().default("0.00"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertCustomerSchema = createInsertSchema(customers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Customer = typeof customers.$inferSelect;
export type InsertCustomer = z.infer<typeof insertCustomerSchema>;

// Stable customer identity aliases. Every storefront identifier (Shopify
// customer id, OTP email, anonymous session) resolves to one internal customer.
export const customerAliases = pgTable("customer_aliases", {
  id: serial("id").primaryKey(),
  customerId: varchar("customer_id").notNull(),
  aliasType: text("alias_type").notNull(), // shopify | otp_email | anon_session
  aliasValue: text("alias_value").notNull(),
  shop: text("shop"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("customer_aliases_alias_unique").on(table.aliasType, table.aliasValue, table.shop),
  index("customer_aliases_customer_idx").on(table.customerId),
]);

export const insertCustomerAliasSchema = createInsertSchema(customerAliases).omit({
  id: true,
  createdAt: true,
});
export type CustomerAlias = typeof customerAliases.$inferSelect;
export type InsertCustomerAlias = z.infer<typeof insertCustomerAliasSchema>;

// Materialized credit balance. Atomic enforcement point for Studio Credits;
// credit_ledger is the audit + idempotency trail.
export const creditBalances = pgTable("credit_balances", {
  customerId: varchar("customer_id").primaryKey(),
  /** Total Studio Credits (earned + pack). Authoritative for spend checks. */
  credits: integer("credits").notNull().default(0),
  /** Credits earned via Reward Ladder (burn merchant quota at spend). */
  earnedCredits: integer("earned_credits").notNull().default(0),
  /** Credits from merchant-mediated packs (billed wholesale at grant; no quota burn). */
  packCredits: integer("pack_credits").notNull().default(0),
  freeGenerationsUsed: integer("free_generations_used").notNull().default(0),
  version: integer("version").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertCreditBalanceSchema = createInsertSchema(creditBalances);
export type CreditBalance = typeof creditBalances.$inferSelect;
export type InsertCreditBalance = z.infer<typeof insertCreditBalanceSchema>;

// Append-only credit ledger. Every mutation must have a stable idempotency key.
export const creditLedger = pgTable("credit_ledger", {
  id: serial("id").primaryKey(),
  customerId: varchar("customer_id").notNull(),
  deltaCredits: integer("delta_credits").notNull(),
  /** Bucket this delta applies to: earned | pack (null for free_generation bookkeeping). */
  source: text("source"),
  shop: text("shop"),
  relatedEntityId: text("related_entity_id"),
  quotaBucketKey: text("quota_bucket_key"),
  reason: text("reason").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  externalRef: text("external_ref"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("credit_ledger_customer_created_idx").on(table.customerId, table.createdAt),
  index("credit_ledger_related_entity_idx").on(table.relatedEntityId),
]);

export const insertCreditLedgerSchema = createInsertSchema(creditLedger).omit({
  id: true,
  createdAt: true,
});
export type CreditLedger = typeof creditLedger.$inferSelect;
export type InsertCreditLedger = z.infer<typeof insertCreditLedgerSchema>;

/** Per-shop Reward Ladder rung configuration. */
export const rewardLadderRungs = pgTable("reward_ladder_rungs", {
  id: serial("id").primaryKey(),
  shop: text("shop").notNull(),
  /** free_anonymous | email_signup | share_design | purchase_threshold */
  rungKey: text("rung_key").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Credits granted when the rung is completed (free_anonymous uses free-gen limit instead). */
  creditAmount: integer("credit_amount").notNull().default(1),
  /** For purchase_threshold: minimum order subtotal in cents. */
  thresholdCents: integer("threshold_cents"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("reward_ladder_rungs_shop_key").on(table.shop, table.rungKey),
  index("reward_ladder_rungs_shop_idx").on(table.shop),
]);

export const insertRewardLadderRungSchema = createInsertSchema(rewardLadderRungs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type RewardLadderRung = typeof rewardLadderRungs.$inferSelect;
export type InsertRewardLadderRung = z.infer<typeof insertRewardLadderRungSchema>;

/**
 * Reward Ladder grants.
 * Intended uniqueness (see server/migrations/reward-grants-repeatable-rungs.sql — not auto-run):
 *   email_signup / other: UNIQUE (shop, customer_id, rung_key)
 *   share_design / purchase_threshold: UNIQUE (shop, customer_id, rung_key, related_entity_id)
 * Drizzle still declares the old once-per-rung index so `drizzle-kit push` does not drop it first.
 */
export const rewardGrants = pgTable("reward_grants", {
  id: serial("id").primaryKey(),
  shop: text("shop").notNull(),
  customerId: varchar("customer_id").notNull(),
  rungKey: text("rung_key").notNull(),
  creditsGranted: integer("credits_granted").notNull().default(0),
  relatedEntityId: text("related_entity_id"),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("reward_grants_shop_customer_rung").on(table.shop, table.customerId, table.rungKey),
  index("reward_grants_customer_idx").on(table.customerId),
]);

export const insertRewardGrantSchema = createInsertSchema(rewardGrants).omit({
  id: true,
  createdAt: true,
});
export type RewardGrant = typeof rewardGrants.$inferSelect;
export type InsertRewardGrant = z.infer<typeof insertRewardGrantSchema>;

// Merchant settings
export const merchants = pgTable("merchants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().unique(),
  storeName: text("store_name"),
  printifyApiToken: text("printify_api_token"),
  printifyShopId: text("printify_shop_id"),
  useBuiltInNanoBanana: boolean("use_built_in_nano_banana").notNull().default(true),
  customNanoBananaToken: text("custom_nano_banana_token"),
  subscriptionTier: text("subscription_tier").notNull().default("free"),
  monthlyGenerationLimit: integer("monthly_generation_limit").notNull().default(100),
  generationsThisMonth: integer("generations_this_month").notNull().default(0),
  brandingSettings: json("branding_settings"),
  /** Merchant own-key entitlement — reserved, not read anywhere yet. */
  canUseOwnApiKeys: boolean("can_use_own_api_keys").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Shopify app installations - separate from merchants for multi-shop support
export const shopifyInstallations = pgTable("shopify_installations", {
  id: serial("id").primaryKey(),
  merchantId: varchar("merchant_id"),
  shopDomain: text("shop_domain").notNull().unique(),
  accessToken: text("access_token").notNull(),
  /** Refresh token for Shopify expiring offline access tokens (null = legacy non-expiring). */
  refreshToken: text("refresh_token"),
  /** When accessToken expires (null = non-expiring / unknown). */
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  /** When refreshToken expires (typically ~90 days). */
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  /** Which Shopify app minted this shop's token: primary | creators | petposterous. Null until the first verified install or webhook. */
  shopifyApp: text("shopify_app"),
  /** Null until a merchant chooses. Petposterous is turned on by the startup fill. */
  sizeFinderGuaranteeEnabled: boolean("size_finder_guarantee_enabled"),
  sizeFinderGuaranteeTitle: text("size_finder_guarantee_title"),
  sizeFinderGuaranteeDetail: text("size_finder_guarantee_detail"),
  sizeFinderGuaranteeUrl: text("size_finder_guarantee_url"),
  status: text("status").notNull().default("active"),
  installedAt: timestamp("installed_at").defaultNow().notNull(),
  uninstalledAt: timestamp("uninstalled_at"),
  // Per-shop customizer settings
  customizerHubUrl: text("customizer_hub_url"), // Fallback redirect URL for disabled customizer pages; defaults to "/"
  // Billing / plan state
  // planName: trial | starter | dabbler | pro | pro_plus  (null = no plan selected yet)
  // planStatus: trialing | active | expired | cancelled   (null = no plan)
  planName: text("plan_name"),
  planStatus: text("plan_status"),
  trialStartedAt: timestamp("trial_started_at"),
  billingSubscriptionId: text("billing_subscription_id"), // Shopify AppSubscription GID
  // Shopify AppSubscriptionLineItem GID for the metered (usage) pricing line.
  // Set when a paid subscription is created/approved with an overage usage line.
  // Null for trial subscriptions (no overage) and for legacy subscribers who
  // subscribed before usage-charge billing existed — those merchants must
  // re-subscribe to enable overage billing (see /api/appai/billing/plan).
  billingUsageLineItemId: text("billing_usage_line_item_id"),
  billingCurrentPeriodEnd: timestamp("billing_current_period_end"),
  // Per-merchant generation metering (plan quota enforcement).
  // generationMonth is the bucket key the counters belong to:
  //   - "YYYY-MM" (UTC) for paid plans (resets each calendar month)
  //   - "trial"          for trial / no-plan (cumulative — 20 free total, never resets)
  // monthlyGenerationsUsed counts ALL generations (free + overage) in the bucket.
  // monthlyOverageUsed counts only the overage units (for billing tally).
  generationMonth: text("generation_month"),
  monthlyGenerationsUsed: integer("monthly_generations_used").notNull().default(0),
  monthlyOverageUsed: integer("monthly_overage_used").notNull().default(0),
  // Merchant opt-in for pay-as-you-go overage (USD; billed per generation after included quota).
  overageOptInEnabled: boolean("overage_opt_in_enabled").notNull().default(false),
  overageBudgetCents: integer("overage_budget_cents"),
  overageRecurring: boolean("overage_recurring").notNull().default(false),
  overageOptInAt: timestamp("overage_opt_in_at"),
  overageOptInBucketKey: text("overage_opt_in_bucket_key"),
  quotaAlert90BucketKey: text("quota_alert_90_bucket_key"),
  quotaAlert100BucketKey: text("quota_alert_100_bucket_key"),
  /** Deferred plan change (downgrades take effect at billing period end). */
  pendingPlanName: text("pending_plan_name"),
  pendingPlanEffectiveAt: timestamp("pending_plan_effective_at"),
  /** Merchant clicked "I've enabled it" on the setup rail's App Embed step. */
  embedConfirmedAt: timestamp("embed_confirmed_at"),
  /**
   * Free AI generations each unique storefront visitor gets before paid credits.
   * Clamped 1–10 in app code; default 2.
   */
  storefrontFreeGensPerVisitor: integer("storefront_free_gens_per_visitor").notNull().default(2),
  /** Bucket key of last "leftover gens / coupon promo" reminder email (YYYY-MM). */
  leftoverGensReminderBucketKey: text("leftover_gens_reminder_bucket_key"),
  /**
   * Wholesale credit cents owed back to the merchant after pack refunds
   * (netted off against future usage charges). Phase 2.
   */
  wholesaleCreditCents: integer("wholesale_credit_cents").notNull().default(0),
  /**
   * Which pricing catalogue this installation is enforced under.
   * Always stamped (backfilled to 0). Offer/new-sub uses the active catalogue;
   * enforcement uses this stamp until the shop re-subscribes.
   */
  pricingVersion: integer("pricing_version").default(0),
  /**
   * Merchant storefront theme snapshot (computed styles from the live theme).
   * Captured by the theme embed and applied on the top-level mobile designer.
   */
  themeSnapshot: jsonb("theme_snapshot").$type<Record<string, string> | null>(),
  /**
   * Add-to-cart architecture kill switch (`shared/atcMode.ts`).
   * shadow-direct = today's synchronous resolve; base-first = Branch C; no-shadow = Branch B.
   */
  atcMode: text("atc_mode").notNull().default("shadow-direct"),
  /**
   * Per-shop override for the active-design-product cap (see
   * PLAN_DESIGN_PRODUCT_LIMITS). Null (default) means "use the plan tier".
   * -1 means unlimited (used for owner / demo / long-horizon beta shops that
   * shouldn't be constrained by a merchant-facing tier). A positive integer
   * sets an explicit per-shop cap (e.g. 100 for a beta tester). Only the
   * platform operator should write this; getEffectiveDesignProductLimit in
   * server/customizer-plans.ts is the single reader so every caller (promote,
   * design-products PATCH) honours it uniformly.
   */
  designProductLimitOverride: integer("design_product_limit_override"),
  /** Unused credit-pack option. Boot adds it so a later mode can turn it on. */
  creditReimbursementMode: text("credit_reimbursement_mode").notNull().default("appai_discount"),
  /** JSON array of pack ids, stored as text. Unused. Default is the original pack. */
  enabledCreditPackIds: text("enabled_credit_pack_ids").notNull().default("[\"5\"]"),
});

/** Versioned SaaS plan catalogue (commit ≠ activate). */
export const pricingCatalogues = pgTable("pricing_catalogues", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),
  status: text("status").notNull(), // committed | active | superseded
  overageSchedule: jsonb("overage_schedule").notNull().$type<
    Array<{ upToInclusive: number | null; priceUsd: number }>
  >(),
  aiCostPerGenUsd: decimal("ai_cost_per_gen_usd", { precision: 10, scale: 4 }).notNull().default("0.0450"),
  committedAt: timestamp("committed_at").defaultNow().notNull(),
  activatedAt: timestamp("activated_at"),
  createdBy: text("created_by"),
});

export const pricingCataloguePlans = pgTable(
  "pricing_catalogue_plans",
  {
    id: serial("id").primaryKey(),
    catalogueId: integer("catalogue_id")
      .notNull()
      .references(() => pricingCatalogues.id, { onDelete: "cascade" }),
    planKey: text("plan_key").notNull(),
    displayName: text("display_name").notNull(),
    priceUsd: decimal("price_usd", { precision: 10, scale: 2 }).notNull(),
    generationQuota: integer("generation_quota").notNull(),
    pageLimit: integer("page_limit").notNull(),
    designProductLimit: integer("design_product_limit").notNull().default(0),
    overageCapUnits: integer("overage_cap_units").notNull().default(0),
    marginOverAiCostPct: decimal("margin_over_ai_cost_pct", { precision: 6, scale: 2 }).notNull().default("50"),
    selfServe: boolean("self_serve").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    uniqueIndex("pricing_catalogue_plans_catalogue_plan_uidx").on(t.catalogueId, t.planKey),
  ],
);

export type PricingCatalogue = typeof pricingCatalogues.$inferSelect;
export type PricingCataloguePlan = typeof pricingCataloguePlans.$inferSelect;

export const insertShopifyInstallationSchema = createInsertSchema(shopifyInstallations).omit({
  id: true,
});
export type ShopifyInstallation = typeof shopifyInstallations.$inferSelect;
export type InsertShopifyInstallation = z.infer<typeof insertShopifyInstallationSchema>;

// One row per overage AI-generation that should be billed to the merchant via a
// Shopify usage charge. Each row is the audit + idempotency + retry record for a
// single appUsageRecordCreate call.
//   - (installation_id, bucket_key, overage_seq) is UNIQUE: overage_seq is the
//     merchant's running overage count within the month bucket (1..overageCap),
//     so each overage unit is billed at most once even under retries/races.
//   - status: pending → charged | failed | skipped
//       pending  = recorded, charge not yet confirmed
//       charged  = Shopify accepted the usage record (shopify_usage_record_id set)
//       failed   = Shopify/API error; eligible for retry
//       skipped  = no usage line on the subscription (legacy subscriber) — the
//                  generation was still allowed; merchant must re-subscribe.
export const merchantUsageCharges = pgTable("merchant_usage_charges", {
  id: serial("id").primaryKey(),
  installationId: integer("installation_id").notNull(),
  shopDomain: text("shop_domain").notNull(),
  bucketKey: text("bucket_key").notNull(),
  overageSeq: integer("overage_seq").notNull(),
  subscriptionLineItemId: text("subscription_line_item_id"),
  priceUsd: decimal("price_usd", { precision: 10, scale: 4 }).notNull(),
  status: text("status").notNull().default("pending"),
  shopifyUsageRecordId: text("shopify_usage_record_id"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => ({
  unitUnique: uniqueIndex("merchant_usage_charges_unit_unique").on(
    t.installationId, t.bucketKey, t.overageSeq,
  ),
  statusIdx: index("merchant_usage_charges_status_idx").on(t.installationId, t.status),
}));

export type MerchantUsageCharge = typeof merchantUsageCharges.$inferSelect;

/** Rolling failure-rate window per shop (founder monitoring). */
export const merchantGenerationHealth = pgTable("merchant_generation_health", {
  id: serial("id").primaryKey(),
  installationId: integer("installation_id").notNull().unique(),
  shopDomain: text("shop_domain").notNull(),
  windowStart: timestamp("window_start").notNull(),
  successCount: integer("success_count").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0),
  lastFailureAt: timestamp("last_failure_at"),
  founderAlertSentAt: timestamp("founder_alert_sent_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type MerchantGenerationHealth = typeof merchantGenerationHealth.$inferSelect;

/** Audit log of founder alert emails sent. */
export const founderAlerts = pgTable("founder_alerts", {
  id: serial("id").primaryKey(),
  installationId: integer("installation_id"),
  shopDomain: text("shop_domain").notNull(),
  alertType: text("alert_type").notNull(),
  failureRate: decimal("failure_rate", { precision: 5, scale: 4 }),
  attempts: integer("attempts"),
  emailSent: boolean("email_sent").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type FounderAlert = typeof founderAlerts.$inferSelect;

/**
 * Audit log + dedupe guard for the daily Printify catalogue OOS scan
 * (server/oos-catalogue-report.ts). One row per run; `ranAt` is checked
 * before starting a new scan so the in-process daily interval and an
 * external cron trigger never double-run (and double-email) on the same day.
 */
export const oosCatalogueScans = pgTable("oos_catalogue_scans", {
  id: serial("id").primaryKey(),
  ranAt: timestamp("ran_at").defaultNow().notNull(),
  productsScanned: integer("products_scanned").notNull().default(0),
  fullyOosCount: integer("fully_oos_count").notNull().default(0),
  criticalCount: integer("critical_count").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  emailSent: boolean("email_sent").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type OosCatalogueScan = typeof oosCatalogueScans.$inferSelect;

export const insertMerchantSchema = createInsertSchema(merchants).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Merchant = typeof merchants.$inferSelect;
export type InsertMerchant = z.infer<typeof insertMerchantSchema>;

// Design source types
export const DESIGN_SOURCES = ["ai", "upload", "kittl"] as const;
export type DesignSource = typeof DESIGN_SOURCES[number];

// Designs created by customers
export const designs = pgTable("designs", {
  id: serial("id").primaryKey(),
  customerId: varchar("customer_id").notNull(),
  merchantId: varchar("merchant_id"),
  productTypeId: integer("product_type_id"),
  prompt: text("prompt").notNull(),
  stylePreset: text("style_preset"),
  referenceImageUrl: text("reference_image_url"),
  generatedImageUrl: text("generated_image_url"),
  thumbnailImageUrl: text("thumbnail_image_url"),
  size: text("size").notNull(),
  frameColor: text("frame_color").notNull().default("black"),
  aspectRatio: text("aspect_ratio").notNull().default("3:4"),
  transformScale: integer("transform_scale").notNull().default(100),
  transformX: integer("transform_x").notNull().default(50),
  transformY: integer("transform_y").notNull().default(50),
  colorTier: text("color_tier"),
  alternateImageUrl: text("alternate_image_url"),
  designSource: text("design_source").notNull().default("ai"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertDesignSchema = createInsertSchema(designs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Design = typeof designs.$inferSelect;
export type InsertDesign = z.infer<typeof insertDesignSchema>;

// Orders sent to Printify
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  designId: integer("design_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  merchantId: varchar("merchant_id"),
  printifyOrderId: text("printify_order_id"),
  status: text("status").notNull().default("pending"),
  size: text("size").notNull(),
  frameColor: text("frame_color").notNull(),
  quantity: integer("quantity").notNull().default(1),
  priceInCents: integer("price_in_cents").notNull(),
  shippingInCents: integer("shipping_in_cents").notNull().default(0),
  creditRefundInCents: integer("credit_refund_in_cents").notNull().default(0),
  shippingAddress: text("shipping_address"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertOrderSchema = createInsertSchema(orders).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type Order = typeof orders.$inferSelect;
export type InsertOrder = z.infer<typeof insertOrderSchema>;

// Generation logs for admin stats
export const generationLogs = pgTable("generation_logs", {
  id: serial("id").primaryKey(),
  merchantId: varchar("merchant_id"),
  customerId: varchar("customer_id"),
  designId: integer("design_id"),
  promptLength: integer("prompt_length"),
  hadReferenceImage: boolean("had_reference_image").notNull().default(false),
  stylePreset: text("style_preset"),
  size: text("size"),
  success: boolean("success").notNull().default(true),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertGenerationLogSchema = createInsertSchema(generationLogs).omit({
  id: true,
  createdAt: true,
});
export type GenerationLog = typeof generationLogs.$inferSelect;
export type InsertGenerationLog = z.infer<typeof insertGenerationLogSchema>;

// Per-generation provider telemetry (server-only; never serialized to clients).
// No prompts, punchlines, pet names, reference URLs, emails or credentials.
// job_id joins to generation_jobs / _appai_job_id cart property for save → cart → purchase.
export const generationEvents = pgTable("generation_events", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),
  jobId: varchar("job_id"),
  merchantId: varchar("merchant_id"),
  shopDomain: text("shop_domain"),
  route: text("route"),
  experienceProfile: text("experience_profile"),
  stylePack: text("style_pack"),
  styleSlug: text("style_slug"),
  productFamily: text("product_family"),
  visualSystem: text("visual_system"),
  conceptFramework: text("concept_framework"),
  provider: text("provider"),
  credentialScope: text("credential_scope"),
  credentialRef: text("credential_ref"),
  model: text("model"),
  quality: text("quality"),
  size: text("size"),
  transparent: boolean("transparent"),
  transparentFraction: decimal("transparent_fraction", { precision: 6, scale: 4 }),
  attempts: integer("attempts"),
  durationMs: integer("duration_ms"),
  usage: jsonb("usage"),
  estimatedCostUsd: decimal("estimated_cost_usd", { precision: 10, scale: 6 }),
  providerRequestId: text("provider_request_id"),
  providerMime: text("provider_mime"),
  success: boolean("success").notNull(),
  errorCategory: text("error_category"),
  endUserHash: text("end_user_hash"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export type InsertGenerationEvent = typeof generationEvents.$inferInsert;

// Staging-only render probe results (QA tooling; never written in production).
// Verbatim probes store a prompt id + length only. Style-example batches also
// store the composed prompt and the pinned concept so a set can be regenerated.
// Images live in a private bucket.
export const renderProbeResults = pgTable("render_probe_results", {
  id: serial("id").primaryKey(),
  experiment: text("experiment").notNull(),
  promptId: text("prompt_id").notNull(),
  promptChars: integer("prompt_chars"),
  run: integer("run"),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  rendererId: text("renderer_id"),
  aspectRatio: text("aspect_ratio"),
  imageSize: text("image_size"),
  width: integer("width"),
  height: integer("height"),
  mimeType: text("mime_type"),
  providerMs: integer("provider_ms"),
  totalMs: integer("total_ms"),
  usage: jsonb("usage"),
  thoughtsTokens: integer("thoughts_tokens"),
  estimatedCostUsd: decimal("estimated_cost_usd", { precision: 10, scale: 6 }),
  edges: jsonb("edges"),
  providerRequestId: text("provider_request_id"),
  storagePath: text("storage_path"),
  success: boolean("success").notNull(),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  /** style-batch:<id> rows. Null on verbatim probes. */
  batchId: text("batch_id"),
  visualSystem: text("visual_system"),
  conceptFramework: text("concept_framework"),
  composedPrompt: text("composed_prompt"),
  credentialRef: text("credential_ref"),
  route: text("route"),
  referencePhotoId: text("reference_photo_id"),
  behavior: text("behavior"),
  productFamily: text("product_family"),
  conceptSnapshot: jsonb("concept_snapshot"),
});

// Encrypted provider API keys (operator-entered). Only scope "platform" is used today;
// "shop" + shopId are reserved for merchant own-key mode. Unique live-ref index lives in
// server/migrations/startup.ts (expression + partial index).
export const providerCredentials = pgTable("provider_credentials", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(),
  scope: text("scope").notNull().default("platform"),
  shopId: varchar("shop_id"),
  credentialRef: text("credential_ref").notNull(),
  /** AES-256-GCM ciphertext only (server/credential-crypto.ts). */
  encryptedKey: text("encrypted_key").notNull(),
  lastFour: text("last_four").notNull(),
  /** active | invalid | unchecked | disabled */
  status: text("status").notNull().default("unchecked"),
  lastValidatedAt: timestamp("last_validated_at"),
  lastValidationError: text("last_validation_error"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export type ProviderCredentialRow = typeof providerCredentials.$inferSelect;

// Coupon codes for credits
export const coupons = pgTable("coupons", {
  id: serial("id").primaryKey(),
  merchantId: varchar("merchant_id").notNull(),
  code: varchar("code", { length: 50 }).notNull().unique(),
  creditAmount: integer("credit_amount").notNull(),
  maxUses: integer("max_uses"),
  usedCount: integer("used_count").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertCouponSchema = createInsertSchema(coupons).omit({
  id: true,
  usedCount: true,
  createdAt: true,
});
export type Coupon = typeof coupons.$inferSelect;
export type InsertCoupon = z.infer<typeof insertCouponSchema>;

// Coupon redemptions tracking
export const couponRedemptions = pgTable("coupon_redemptions", {
  id: serial("id").primaryKey(),
  couponId: integer("coupon_id").notNull(),
  customerId: varchar("customer_id").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertCouponRedemptionSchema = createInsertSchema(couponRedemptions).omit({
  id: true,
  createdAt: true,
});
export type CouponRedemption = typeof couponRedemptions.$inferSelect;
export type InsertCouponRedemption = z.infer<typeof insertCouponRedemptionSchema>;

// Merchant style presets (customizable)
export const stylePresets = pgTable("style_presets", {
  id: serial("id").primaryKey(),
  merchantId: varchar("merchant_id").notNull(),
  name: text("name").notNull(),
  /** Stable catalog identity (STYLE_PRESETS.id). Null = merchant-created custom style. */
  catalogSlug: text("catalog_slug"),
  promptPrefix: text("prompt_prefix").notNull(),
  promptPrefixDark: text("prompt_prefix_dark"),
  category: text("category").notNull().default("all"),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  baseImageUrl: text("base_image_url"),
  promptPlaceholder: text("prompt_placeholder"),
  descriptionOptional: boolean("description_optional").notNull().default(false),
  /** merchant = Shopify app row; global/custom = creator-platform catalog eligibility. */
  creatorScope: text("creator_scope").notNull().default("merchant"),
  /**
   * Slot-composed base prompt. Null on every existing row and the version switch for the
   * new composition path: null = legacy `promptPrefix` concatenation, byte-identical to
   * today. `promptPrefix` / `promptPrefixDark` are frozen and never read or written here.
   * Clearing this column reverts a style to legacy handling.
   */
  promptTemplate: text("prompt_template"),
  /** APPAREL_TRANSPARENT | FULL_BLEED. Null = fall back to `category` behaviour. */
  outputMode: text("output_mode"),
  negativePrompt: text("negative_prompt"),
  /** Per-style chroma plate colour. Null = global #FF00FF. */
  chromaHex: text("chroma_hex"),
  paletteMaxColors: integer("palette_max_colors"),
  /** Max coverage before crackle risk. */
  inkLoadCeilingPercent: integer("ink_load_ceiling_percent"),
  /** Per-style override of the APPAREL_VECTORIZE env. Null = use env. */
  vectorizeEnabled: boolean("vectorize_enabled"),
  /** gpt-image-2 or null = current nano-banana. */
  generationModel: text("generation_model"),
  /** low (default) | medium | high | auto. Null = low for gpt-image-2. */
  generationQuality: text("generation_quality"),
  /** Supported ratios for full-bleed output. */
  aspectRatios: jsonb("aspect_ratios"),
  /** Slot definitions the customer fills. */
  userSlotSchema: jsonb("user_slot_schema"),
  /**
   * Background picker + default fill. Null = inherit today's floating/product gate.
   * These are the global style values; a later per-merchant override can sit on top.
   */
  backgroundSelectorEnabled: boolean("background_selector_enabled"),
  /** "#RRGGBB" | "none" | null (inherit). */
  defaultBackgroundColor: text("default_background_color"),
  backgroundRequired: boolean("background_required"),
  /** Null = standard. "pack_only" = only reachable through an assigned style pack (shared/stylePacks.ts). */
  visibility: text("visibility"),
  /** Declared customer inputs (StyleInputCapabilities). Null = legacy style, today's behaviour. */
  inputCapabilities: jsonb("input_capabilities"),
  /** Model on non-apparel (decor) products. Null = same as generation_model. */
  generationModelDecor: text("generation_model_decor"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Curated style set a store/page can expose (`customizer_pages.style_config`
 * `{mode:"pack", packId}`). merchant_id null = platform pack, usable only by
 * merchants listed in `style_pack_merchants`.
 */
export const stylePacks = pgTable(
  "style_packs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    merchantId: varchar("merchant_id"),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** Code-level prompt profile (shared/stylePackProfiles.ts). Null = no pack layers. */
    promptProfileKey: text("prompt_profile_key"),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("style_packs_slug_idx").on(table.slug)],
);

/** Pack membership, keyed by catalog slug so one pack maps onto every merchant's own rows. */
export const stylePackItems = pgTable(
  "style_pack_items",
  {
    id: serial("id").primaryKey(),
    packId: varchar("pack_id").notNull(),
    catalogSlug: text("catalog_slug"),
    /** Merchant custom styles (catalog_slug null). */
    stylePresetId: integer("style_preset_id"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("style_pack_items_pack_idx").on(table.packId)],
);

/** Explicit assignment of a platform pack to a merchant. */
export const stylePackMerchants = pgTable(
  "style_pack_merchants",
  {
    id: serial("id").primaryKey(),
    packId: varchar("pack_id").notNull(),
    merchantId: varchar("merchant_id").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("style_pack_merchants_uidx").on(table.packId, table.merchantId)],
);

/**
 * Store experience profile: how a store presents the shared customizer
 * (brand, copy, extra creative controls). merchant_id null = platform profile,
 * usable only by merchants in `experience_profile_merchants`. Config shape:
 * shared/experienceProfile.ts.
 */
export const experienceProfiles = pgTable(
  "experience_profiles",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    merchantId: varchar("merchant_id"),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    stylePackId: varchar("style_pack_id"),
    isActive: boolean("is_active").notNull().default(true),
    config: jsonb("config"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("experience_profiles_slug_idx").on(table.slug)],
);

export const experienceProfileMerchants = pgTable(
  "experience_profile_merchants",
  {
    id: serial("id").primaryKey(),
    profileId: varchar("profile_id").notNull(),
    merchantId: varchar("merchant_id").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("experience_profile_merchants_uidx").on(table.profileId, table.merchantId)],
);

export type ExperienceProfileRow = typeof experienceProfiles.$inferSelect;

export type StylePack = typeof stylePacks.$inferSelect;
export type StylePackItem = typeof stylePackItems.$inferSelect;
export type StylePackMerchant = typeof stylePackMerchants.$inferSelect;

export const insertStylePresetSchema = createInsertSchema(stylePresets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type StylePresetDB = typeof stylePresets.$inferSelect;
export type InsertStylePreset = z.infer<typeof insertStylePresetSchema>;

/** One-tap starting points for a style: a complete slot set, not a prompt fragment. */
export const stylePromptSuggestions = pgTable(
  "style_prompt_suggestions",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    stylePresetId: integer("style_preset_id").notNull(),
    /** User-facing chip text. */
    label: text("label").notNull(),
    /** Complete slot set — one tap must yield a viable design. */
    slotValues: jsonb("slot_values").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    timesUsed: integer("times_used").notNull().default(0),
    timesPublished: integer("times_published").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("style_prompt_suggestions_style_idx").on(table.stylePresetId)],
);

export const insertStylePromptSuggestionSchema = createInsertSchema(stylePromptSuggestions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type StylePromptSuggestion = typeof stylePromptSuggestions.$inferSelect;
export type InsertStylePromptSuggestion = z.infer<typeof insertStylePromptSuggestionSchema>;

/** Reusable blocked-term sets. Separate table so one set can back several stores. */
export const ipGuardrails = pgTable("ip_guardrails", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  /** String array — exact + fuzzy terms. */
  blockedTerms: jsonb("blocked_terms").notNull().default(sql`'[]'::jsonb`),
  /** Appended to every negative prompt in scope. */
  negativeInjection: text("negative_injection"),
  postGenOcrCheck: boolean("post_gen_ocr_check").notNull().default(false),
  /** BLOCK | FLAG_FOR_REVIEW */
  severity: text("severity").notNull().default("BLOCK"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertIpGuardrailSchema = createInsertSchema(ipGuardrails).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type IpGuardrail = typeof ipGuardrails.$inferSelect;
export type InsertIpGuardrail = z.infer<typeof insertIpGuardrailSchema>;

/** Per-creator niche storefront identity. `ipGuardrailId` points at ip_guardrails (no FK, repo convention). */
export const nicheStoreConfigs = pgTable(
  "niche_store_configs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    brandName: text("brand_name").notNull(),
    niche: text("niche").notNull(),
    voiceGuidelines: text("voice_guidelines"),
    printedInUsa: boolean("printed_in_usa").notNull().default(false),
    /** Badges, shipping copy, claims. */
    trustConfig: jsonb("trust_config"),
    ipGuardrailId: varchar("ip_guardrail_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("niche_store_configs_creator_uidx").on(table.creatorId)],
);

export const insertNicheStoreConfigSchema = createInsertSchema(nicheStoreConfigs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type NicheStoreConfig = typeof nicheStoreConfigs.$inferSelect;
export type InsertNicheStoreConfig = z.infer<typeof insertNicheStoreConfigSchema>;

// Product types for different customizable products (Framed Prints, Pillows, Mugs, etc.)
export const productTypes = pgTable("product_types", {
  id: serial("id").primaryKey(),
  merchantId: varchar("merchant_id"),
  name: text("name").notNull(),
  description: text("description"),
  printifyBlueprintId: integer("printify_blueprint_id"),
  printifyProviderId: integer("printify_provider_id"),
  mockupTemplateUrl: text("mockup_template_url"),
  sizes: text("sizes").notNull().default("[]"),
  frameColors: text("frame_colors").notNull().default("[]"),
  variantMap: text("variant_map").notNull().default("{}"),
  selectedSizeIds: text("selected_size_ids").notNull().default("[]"),
  selectedColorIds: text("selected_color_ids").notNull().default("[]"),
  aspectRatio: text("aspect_ratio").notNull().default("3:4"),
  printShape: text("print_shape").notNull().default("rectangle"),
  printAreaWidth: integer("print_area_width"),
  printAreaHeight: integer("print_area_height"),
  bleedMarginPercent: integer("bleed_margin_percent").notNull().default(5),
  designerType: text("designer_type").notNull().default("generic"),
  sizeType: text("size_type").notNull().default("dimensional"),
  hasPrintifyMockups: boolean("has_printify_mockups").notNull().default(false),
  baseMockupImages: text("base_mockup_images").notNull().default("{}"),
  primaryMockupIndex: integer("primary_mockup_index").notNull().default(0),
  doubleSidedPrint: boolean("double_sided_print").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  shopifyProductId: text("shopify_product_id"),
  shopifyProductHandle: text("shopify_product_handle"),
  shopifyProductUrl: text("shopify_product_url"),
  shopifyShopDomain: text("shopify_shop_domain"), // Which shop this product was published to
  shopifyVariantIds: json("shopify_variant_ids"), // Maps size:color to Shopify variant ID
  /** Print sides = "Front + Back" variant ids, keyed size:color like shopifyVariantIds (which holds Front). */
  shopifyVariantIdsBoth: json("shopify_variant_ids_both"),
  /**
   * Operator override for the Print sides option. null = derived (on where
   * front+back costs exist); false = off even with back costs.
   */
  printSidesEnabled: boolean("print_sides_enabled"),
  /**
   * Reserved per-type override. The column default stays "center". Catalogue
   * Softstyle (blueprint 145) and Comfort Colors (blueprint 706), provider 99,
   * stay top-anchored in placementForCatalogueType until an operator choice
   * is stored here. A stored "center" is still the column default, so runtime
   * does not treat it as that choice.
   */
  printVerticalAnchor: text("print_vertical_anchor").notNull().default("center"),
  /**
   * Maximum design size inside the front print area, in inches. Null means
   * the art may fill the whole print area, unless the shop and blueprint are
   * a catalogue shirt (145 or 706, provider 99), which uses that shirt's zone.
   */
  printChestWidthIn: decimal("print_chest_width_in", { precision: 5, scale: 2 }),
  printChestHeightIn: decimal("print_chest_height_in", { precision: 5, scale: 2 }),
  /**
   * Words added to a design title when this type is published. Empty blocks
   * publish. Null means the suggestion has not been stored yet.
   */
  listingGarmentWord: text("listing_garment_word"),
  /** Leading-hyphen slug, or empty. Never a bare number — Shopify owns "-1". */
  listingHandleSuffix: text("listing_handle_suffix"),
  listingStyleLabel: text("listing_style_label"),
  /** Short accordion lines, one sentence per line. Null until the cleaner has stored them. */
  garmentComfortCopy: text("garment_comfort_copy"),
  garmentDurabilityCopy: text("garment_durability_copy"),
  /** tee | long-sleeve | sweatshirt. Null until inferred from the type name. */
  garmentShape: text("garment_shape"),
  /** Inches of ease for closer, relaxed, and oversized. Null uses the shape default. */
  garmentFitEase: json("garment_fit_ease").$type<{ closer: number; relaxed: number; oversized: number }>(),
  /** Garment measurements for the sizes this type sells. Null until a chart is copied. */
  garmentMeasurements: json("garment_measurements").$type<{
    model: string;
    columns: Array<{ key: string; label: string; role: "chest" | "length" | "other" }>;
    rows: Array<{ size: string; values: Record<string, number> }>;
    toleranceNote: string;
  }>(),
  /**
   * Colour-blank photographs and the colour list are read from this product
   * type. Null means this type owns its blanks. Writes stay on the owner.
   */
  blankSourceProductTypeId: integer("blank_source_product_type_id"),
  lastPushedToShopify: timestamp("last_pushed_to_shopify"),
  printifyCosts: text("printify_costs").default("{}"),
  /**
   * Retail prices for front+back (or Print Side = both) keyed like shopifyVariantIds
   * (`sizeName:colorName` or blank variant id). Front-only retail lives on the Shopify
   * variant price; this map is the surcharge tier used for “from $X” + live ATC.
   */
  variantPricesBoth: text("variant_prices_both").default("{}"),
  /**
   * Optional crossed-out price per size name, e.g. {"S":"34.95","2XL":"39.50"}.
   * Null or {} means this type has no compare-at. Resync clears Shopify when a size is empty.
   */
  compareAtBySize: text("compare_at_by_size"),
  isAllOverPrint: boolean("is_all_over_print").notNull().default(false),
  placeholderPositions: text("placeholder_positions").default("[]"),
  /**
   * Flat-lay SVG/PNG URLs for each panel position — used as panel backgrounds in the
   * Place on Item viewer. Stored as JSON object: { "front_right": "https://...", ... }
   * Populated at product import time from the Printify blueprint variants `views` field.
   */
  panelFlatLayImages: text("panel_flat_lay_images").default("{}"),
  /** Optional AOP layout template (e.g. leggings_v1) — overrides name-based layout inference in PatternCustomizer. */
  aopTemplateId: text("aop_template_id"),
  /**
   * Optional published hoodie panel-mapping template name (e.g.
   * `unisex-zip-hoodie-aop-L`). When set, the storefront uses the new
   * mesh-warp HoodieAopPlacer instead of the legacy PatternCustomizer for
   * this product. Looked up in the Supabase `hoodie-templates` bucket via
   * `server/hoodieTemplateStore.ts`. Server-side handle only — never shown
   * to customers.
   */
  panelMappingTemplate: text("panel_mapping_template"),
  /**
   * On-the-fly mockup eligibility tier, derived at import time by the flat
   * calibration harvest (`server/flat-calibration.ts`):
   *   - `flat`   : planar print surface -> homography composite locally
   *   - `mesh`   : mildly curved (e.g. cap front) -> low-density mesh warp
   *   - `reject` : curved/wrap/3D (mug, shoe) -> keep using Printify mockups
   * Null/empty means not yet calibrated (falls back to Printify).
   */
  onTheFlyTier: text("on_the_fly_tier"),
  /** Calibration lifecycle: pending | running | ready | failed | unsupported. */
  flatCalibrationStatus: text("flat_calibration_status"),
  /**
   * Flat-mockup calibration manifest (JSON). Per view (front/back): print-file
   * pixel dims, visible + bleed rects (normalized), mask/shading asset URLs,
   * optional mesh nodes (mesh tier), planarity score and coverage. Plus a
   * `blanks` map of {colorOrModelId: {view: blankUrl}}. Assets live in the
   * Supabase `flat-calibration` bucket (see server/supabaseFlatCalibration.ts).
   */
  flatCalibration: text("flat_calibration").default("{}"),
  /** Override storefront UX: auto | flat | aop | printify */
  storefrontMockupMode: text("storefront_mockup_mode"),
  /** Override order print-file layout: auto | standard | flat | aop | tote_folded_v1 */
  fulfillmentLayout: text("fulfillment_layout"),
  /**
   * Procedural woven-fabric texture on flat on-the-fly mockups (tapestry, etc.).
   * Defaults off; blueprint 1649 enables automatically unless explicitly set.
   */
  fabricWeaveTexture: boolean("fabric_weave_texture"),
  colorOptionName: text("color_option_name"), // Actual option name from Printify blueprint (e.g. "Material", "Fabric", "Color")
  /**
   * Daily Printify stock scan results (server/oos-catalogue-report.ts).
   * oosStatus: "ok" | "critical" | "fully_oos" | "error" | "unknown" (unscanned).
   * oosDetail: JSON { unavailableLabels: string[], error: string | null }.
   */
  lastOosScanAt: timestamp("last_oos_scan_at"),
  oosAvailableVariants: integer("oos_available_variants"),
  oosTotalVariants: integer("oos_total_variants"),
  oosStatus: text("oos_status"),
  oosDetail: text("oos_detail").default("{}"),
  /**
   * Product Intelligence (see docs/product-intelligence-architecture.md).
   * pricingStrategy: maintain_margin | maintain_price | notify_only
   * productHealth: healthy | needs_review | attention_required
   * variantAvailability: JSON map sizeId:colorId → in_stock | out_of_stock | removed
   */
  pricingVersion: integer("pricing_version").notNull().default(0),
  lastProductSyncAt: timestamp("last_product_sync_at"),
  defaultMarkupPercent: integer("default_markup_percent"),
  pricingStrategy: text("pricing_strategy").notNull().default("notify_only"),
  minMarginPercent: integer("min_margin_percent"),
  productHealth: text("product_health").notNull().default("healthy"),
  variantAvailability: text("variant_availability").default("{}"),
  shippingSnapshot: text("shipping_snapshot").default("{}"),
  /**
   * Platform catalogue reference row (not a merchant import). Used so daily
   * Product Sync / OOS cover every published blueprint for Profit Insights.
   */
  isPlatformCatalogRef: boolean("is_platform_catalog_ref").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertProductTypeSchema = createInsertSchema(productTypes).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type ProductType = typeof productTypes.$inferSelect;
export type InsertProductType = z.infer<typeof insertProductTypeSchema>;

/** Current Product Intelligence row: one supplier variant × print-area config. */
export const catalogVariantCosts = pgTable(
  "catalog_variant_costs",
  {
    id: serial("id").primaryKey(),
    productTypeId: integer("product_type_id").notNull(),
    supplier: text("supplier").notNull().default("printify"),
    blueprintId: integer("blueprint_id"),
    providerId: integer("provider_id"),
    supplierProductId: text("supplier_product_id"),
    supplierVariantId: text("supplier_variant_id").notNull(),
    productName: text("product_name"),
    variantName: text("variant_name"),
    size: text("size"),
    color: text("color"),
    printAreaKey: text("print_area_key").notNull().default("front"),
    printAreasJson: text("print_areas_json").default("[]"),
    baseCogsCents: integer("base_cogs_cents"),
    previousCogsCents: integer("previous_cogs_cents"),
    shippingFirstItemUsCents: integer("shipping_first_item_us_cents"),
    currency: text("currency").notNull().default("USD"),
    available: boolean("available").notNull().default(true),
    availabilityStatus: text("availability_status").notNull().default("unknown"),
    priceChanged: boolean("price_changed").notNull().default(false),
    availabilityChanged: boolean("availability_changed").notNull().default(false),
    isNewVariant: boolean("is_new_variant").notNull().default(false),
    isRemoved: boolean("is_removed").notNull().default(false),
    pricingVersion: integer("pricing_version").notNull().default(1),
    costChecksum: text("cost_checksum"),
    lastSyncedAt: timestamp("last_synced_at").defaultNow().notNull(),
    priceLastChangedAt: timestamp("price_last_changed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("catalog_variant_costs_product_type_idx").on(table.productTypeId),
    index("catalog_variant_costs_variant_idx").on(
      table.productTypeId,
      table.supplier,
      table.supplierVariantId,
      table.printAreaKey,
    ),
  ],
);

export type CatalogVariantCost = typeof catalogVariantCosts.$inferSelect;
export type InsertCatalogVariantCost = typeof catalogVariantCosts.$inferInsert;

/** One Product Sync run (catalogue-wide or single product). */
export const catalogSyncRuns = pgTable("catalog_sync_runs", {
  id: serial("id").primaryKey(),
  scope: text("scope").notNull().default("catalogue"), // catalogue | product
  productTypeId: integer("product_type_id"),
  source: text("source").notNull().default("manual"), // manual | daily | backfill | import
  status: text("status").notNull().default("running"), // running | complete | failed
  productsChecked: integer("products_checked").notNull().default(0),
  variantsChecked: integer("variants_checked").notNull().default(0),
  priceChanges: integer("price_changes").notNull().default(0),
  availabilityChanges: integer("availability_changes").notNull().default(0),
  newVariants: integer("new_variants").notNull().default(0),
  removedVariants: integer("removed_variants").notNull().default(0),
  syncFailures: integer("sync_failures").notNull().default(0),
  summaryJson: text("summary_json").default("{}"),
  error: text("error"),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type CatalogSyncRun = typeof catalogSyncRuns.$inferSelect;

/** Per-variant cost history for pricing_version audit trail. */
export const catalogVariantCostHistory = pgTable(
  "catalog_variant_cost_history",
  {
    id: serial("id").primaryKey(),
    productTypeId: integer("product_type_id").notNull(),
    supplier: text("supplier").notNull().default("printify"),
    supplierVariantId: text("supplier_variant_id").notNull(),
    printAreaKey: text("print_area_key").notNull().default("front"),
    pricingVersion: integer("pricing_version").notNull(),
    previousCogsCents: integer("previous_cogs_cents"),
    newCogsCents: integer("new_cogs_cents"),
    previousShippingUsCents: integer("previous_shipping_us_cents"),
    newShippingUsCents: integer("new_shipping_us_cents"),
    changeReason: text("change_reason").notNull(),
    syncRunId: integer("sync_run_id"),
    changedAt: timestamp("changed_at").defaultNow().notNull(),
  },
  (table) => [
    index("catalog_variant_cost_history_product_idx").on(table.productTypeId),
  ],
);

export type CatalogVariantCostHistory = typeof catalogVariantCostHistory.$inferSelect;

/** Granular Product Intelligence change feed. */
export const catalogSyncEvents = pgTable(
  "catalog_sync_events",
  {
    id: serial("id").primaryKey(),
    productTypeId: integer("product_type_id"),
    syncRunId: integer("sync_run_id"),
    pricingVersion: integer("pricing_version"),
    eventType: text("event_type").notNull(),
    supplierVariantId: text("supplier_variant_id"),
    printAreaKey: text("print_area_key"),
    payloadJson: text("payload_json").default("{}"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("catalog_sync_events_product_idx").on(table.productTypeId),
    index("catalog_sync_events_run_idx").on(table.syncRunId),
  ],
);

export type CatalogSyncEvent = typeof catalogSyncEvents.$inferSelect;

// Shared designs for public sharing via URLs
export const sharedDesigns = pgTable("shared_designs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  designId: integer("design_id"), // Nullable for unsaved designs
  shopDomain: text("shop_domain"),
  productId: text("product_id"),
  productHandle: text("product_handle"),
  shareToken: text("share_token").notNull(),
  imageUrl: text("image_url").notNull(),
  thumbnailUrl: text("thumbnail_url"),
  prompt: text("prompt").notNull(),
  stylePreset: text("style_preset"),
  size: text("size").notNull(),
  frameColor: text("frame_color").notNull(),
  transformScale: integer("transform_scale").notNull().default(100),
  transformX: integer("transform_x").notNull().default(50),
  transformY: integer("transform_y").notNull().default(50),
  productTypeId: integer("product_type_id"),
  expiresAt: timestamp("expires_at"),
  viewCount: integer("view_count").notNull().default(0),
  /** Internal customer id of the sharer, if known — used by the Reward Ladder share_design rung. */
  ownerCustomerId: varchar("owner_customer_id"),
  /** Creator shop that issued the share (keeps share rewards on that store). */
  creatorId: varchar("creator_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertSharedDesignSchema = createInsertSchema(sharedDesigns).omit({
  id: true,
  createdAt: true,
});
export type SharedDesign = typeof sharedDesigns.$inferSelect;
export type InsertSharedDesign = z.infer<typeof insertSharedDesignSchema>;

// Shadow SKU mappings — hidden Shopify products created per design for checkout thumbnail determinism
export const designSkuMappings = pgTable("design_sku_mappings", {
  id: serial("id").primaryKey(),
  shopDomain: text("shop_domain").notNull(),
  sourceVariantId: text("source_variant_id").notNull(),
  designId: text("design_id").notNull(),
  mockupUrl: text("mockup_url").notNull(),
  shadowShopifyProductId: text("shadow_shopify_product_id").notNull(),
  shadowShopifyVariantId: text("shadow_shopify_variant_id").notNull(),
  cleanupStatus: text("cleanup_status"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const insertDesignSkuMappingSchema = createInsertSchema(designSkuMappings).omit({
  id: true,
  createdAt: true,
});
export type DesignSkuMapping = typeof designSkuMappings.$inferSelect;
export type InsertDesignSkuMapping = z.infer<typeof insertDesignSkuMappingSchema>;

// Customizer Pages — merchant-created pages that auto-mount the customizer via the App Embed.
// Each page is a real Shopify Page with a predetermined base product/variant.
// The App Embed script detects the URL handle and mounts the customizer UI automatically.
export const customizerPages = pgTable("customizer_pages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shop: text("shop").notNull(),
  shopifyPageId: text("shopify_page_id"),          // Shopify Admin page ID for updates/deletes
  handle: text("handle").notNull(),                // e.g. "customize-tumbler" → /pages/customize-tumbler
  title: text("title").notNull(),
  baseProductId: text("base_product_id"),
  baseVariantId: text("base_variant_id").notNull(),
  baseProductTitle: text("base_product_title"),    // cached display title
  baseVariantTitle: text("base_variant_title"),    // cached variant title (size/color)
  baseProductPrice: text("base_product_price"),    // cached price string
  /** Set when we emailed that this page was hidden for a $0 / missing retail price. */
  zeroPriceAlertSentAt: timestamp("zero_price_alert_sent_at"),
  baseProductHandle: text("base_product_handle"),  // Shopify product handle for embed iframe
  productTypeId: integer("product_type_id"),       // links to our product type for generation
  /** JSON: { mode: "category", category } | { mode: "selected", presetIds[] } */
  styleConfig: json("style_config"),
  /** Store experience profile (branding/copy/controls). Null = classic customizer. */
  experienceProfileId: varchar("experience_profile_id"),
  /**
   * Regional sibling group link (PARKED design — docs/Shipping-rates-plan/
   * regional-siblings-choice-and-slugs-design-notes.md §1). Pure linking
   * metadata; resolution/redirect logic lands with Phase 4 geo-gating.
   */
  productGroupId: text("product_group_id"),
  /** Intended zones for this sibling (e.g. ["AU"]) — human/ops metadata, never enforcement. */
  intendedZones: jsonb("intended_zones").$type<string[]>(),
  /** preview = merchant-only draft; active = Live; disabled = off (settings retained). */
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertCustomizerPageSchema = createInsertSchema(customizerPages).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CustomizerPage = typeof customizerPages.$inferSelect;
export type InsertCustomizerPage = z.infer<typeof insertCustomizerPageSchema>;

// Generation jobs — async job records for storefront artwork generation.
// POST /api/storefront/generate creates a job and returns immediately.
// GET /api/storefront/generate/status polls for completion.
export const generationJobs = pgTable("generation_jobs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shop: text("shop").notNull(),
  sessionId: text("session_id"),
  customerId: text("customer_id"),
  /** Creator Marketplace attribution (nullable — merchant storefronts leave null). */
  creatorId: varchar("creator_id"),
  creatorSessionId: varchar("creator_session_id"),
  status: text("status").notNull().default("pending"), // pending | running | complete | failed
  prompt: text("prompt").notNull(),
  userPrompt: text("user_prompt"),               // User's original short prompt (without style prefix/suffix)
  stylePreset: text("style_preset"),
  size: text("size"),
  frameColor: text("frame_color"),
  productTypeId: text("product_type_id"),
  referenceImageUrl: text("reference_image_url"),
  designImageUrl: text("design_image_url"),
  thumbnailUrl: text("thumbnail_url"),
  mockupUrls: json("mockup_urls"),              // Saved Printify mockup URLs (array of strings)
  designState: json("design_state"),             // Full design state snapshot (transform, size, color, preset)
  /** Server-owned structured creative brief (style packs). Null on legacy generations. */
  creativeBrief: jsonb("creative_brief"),
  designId: text("design_id"),
  errorMessage: text("error_message"),
  /** How merchant/customer billing applies on success: merchant | customer_paid | customer_free | session */
  billingMode: text("billing_mode"),
  // Pre-created shadow product for instant Add to Cart
  shadowProductId: text("shadow_product_id"),   // Shopify product GID (pre-created after generation)
  shadowVariantId: text("shadow_variant_id"),   // Shopify variant GID (used directly for cart add)
  shadowExpiresAt: timestamp("shadow_expires_at"), // 1h after creation; extended to 48h on cart add
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export type GenerationJob = typeof generationJobs.$inferSelect;
export type InsertGenerationJob = typeof generationJobs.$inferInsert;

// Customizer designs — standalone design records created from the /pages/appai-customize page.
// These are NOT tied to the existing `designs` table (which requires a logged-in customer).
// Status lifecycle: GENERATING → READY | FAILED
export const customizerDesigns = pgTable("customizer_designs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shop: text("shop").notNull(),
  shopifyCustomerId: text("shopify_customer_id"), // optional — set if customer is logged in
  customerKey: text("customer_key"),              // appai_uid (localStorage) or "shopify:<customerId>"
  baseProductId: text("base_product_id"),         // product type ID (our DB) or Shopify product ID
  baseVariantId: text("base_variant_id").notNull(), // Shopify variant ID for add-to-cart
  baseTitle: text("base_title"),
  prompt: text("prompt").notNull(),
  options: json("options"),                        // { stylePreset, sizeId, colorId, productTypeId }
  artworkUrl: text("artwork_url"),                 // AI-generated print file URL
  mockupUrl: text("mockup_url"),                   // Primary mockup image URL (shown in cart/checkout)
  mockupUrls: json("mockup_urls"),                 // All mockup URLs (array of strings)
  status: text("status").notNull().default("GENERATING"), // GENERATING | READY | FAILED
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertCustomizerDesignSchema = createInsertSchema(customizerDesigns).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CustomizerDesign = typeof customizerDesigns.$inferSelect;
export type InsertCustomizerDesign = z.infer<typeof insertCustomizerDesignSchema>;

// Published Products — maps a customizer design to its dedicated Shopify product.
// One product per design ensures mockup images are native Shopify product images,
// giving correct cart/checkout thumbnails without any hacks.
// The Shopify product is created with status="active", not in any collection, so
// it is purchasable via direct variant ID but hidden from storefront navigation.
export const publishedProducts = pgTable("published_products", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shop: text("shop").notNull(),
  designId: text("design_id").notNull(),           // references customizerDesigns.id
  customerKey: text("customer_key"),               // same key as customizerDesigns.customerKey
  shopifyProductId: text("shopify_product_id").notNull(),
  shopifyVariantId: text("shopify_variant_id").notNull(), // the purchasable variant for /cart/add.js
  shopifyProductHandle: text("shopify_product_handle"),
  baseVariantId: text("base_variant_id").notNull(), // the original base variant
  status: text("status").notNull().default("active"), // active | archived | skipped_not_shadow
  expiresAt: timestamp("expires_at"),                 // null = no expiry; set to 6h after creation, extended to 7d if added to cart
  /** Shop-currency minor units added when this shadow was minted. Null on rows from before the surcharge. */
  priceSurchargeCents: integer("price_surcharge_cents"),
  cartAddedAt: timestamp("cart_added_at"),             // set when customer adds to cart (used to extend expiry to 7d)
  orderProtectedAt: timestamp("order_protected_at"),   // set on orders/paid; the reaper must not delete this shadow
  readyAt: timestamp("ready_at"),                     // set when the shadow is purchasable and Ajax-visible
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertPublishedProductSchema = createInsertSchema(publishedProducts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type PublishedProduct = typeof publishedProducts.$inferSelect;
export type InsertPublishedProduct = z.infer<typeof insertPublishedProductSchema>;

/** Background mint queue for base-first ATC. One row per (shop, exact shadow key). */
export const shadowMintJobs = pgTable("shadow_mint_jobs", {
  id: serial("id").primaryKey(),
  shop: text("shop").notNull(),
  key: text("key").notNull(),
  jobId: text("job_id").notNull(),
  baseVariantId: text("base_variant_id").notNull(),
  baseProductId: text("base_product_id").notNull(),
  cfgSnapshot: jsonb("cfg_snapshot").notNull(),
  mockupUrl: text("mockup_url").notNull(),
  priceOverride: text("price_override"),
  state: text("state").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  leaseUntil: timestamp("lease_until"),
  claimedAt: timestamp("claimed_at"),
  readyAt: timestamp("ready_at"),
  /** Set on every enqueue, including a reused row. created_at stays the first insert. */
  enqueuedAt: timestamp("enqueued_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("shadow_mint_jobs_shop_key_uidx").on(table.shop, table.key),
  index("shadow_mint_jobs_claim_idx").on(table.state, table.createdAt),
]);

/**
 * One flywheel design. Recipe columns are required at insert.
 * Title and description stay empty until approval. Dropped rows are kept.
 */
export const designCandidates = pgTable("design_candidates", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shopDomain: text("shop_domain").notNull(),
  status: text("status").notNull().default("pending"),
  /** generated | manual. Manual rows must not train the writer weights. */
  source: text("source").notNull().default("generated"),
  humourOperator: text("humour_operator").notNull(),
  darknessLevel: integer("darkness_level").notNull(),
  species: text("species").notNull(),
  deviceStructure: text("device_structure").notNull(),
  deviceText: text("device_text").notNull(),
  funnyTruth: text("funny_truth").notNull(),
  punchline: text("punchline").notNull().default(""),
  artStyle: text("art_style").notNull(),
  behaviour: text("behaviour").notNull(),
  productFamily: text("product_family").notNull(),
  credentialRef: text("credential_ref").notNull(),
  renderProbeResultId: integer("render_probe_result_id"),
  /** Source artwork in the mockup library. Set when the design is imported or uploaded. */
  artworkPath: text("artwork_path"),
  /** PNG hash from catalogue import. Kept after the import row is cleared so the same file is not created twice. */
  sourceContentHash: text("source_content_hash"),
  /** Stored print file. Set at approval. Null while the design is still pending. */
  printFilePath: text("print_file_path"),
  /** Scene chosen for this design. Re-approval reads this and does not pick another. */
  panelId: text("panel_id"),
  /** Colours the operator ticked. Promote publishes these and no others. */
  selectedColors: jsonb("selected_colors").$type<Array<{ name: string; hex: string }>>(),
  /** Publish-to colour names per product type. Missing key means not saved yet. */
  publishColorTicks: jsonb("publish_color_ticks").$type<Record<string, string[]>>(),
  /** Hero colour name per product type. The first publish puts this mockup first. */
  publishHeroColors: jsonb("publish_hero_colors").$type<Record<string, string>>(),
  /** My Pet tick for the next publish. Null means still on, the same as an omitted publish. */
  publishMyPetEnabled: boolean("publish_my_pet_enabled"),
  title: text("title"),
  description: text("description"),
  dropReason: text("drop_reason"),
  designProductId: varchar("design_product_id"),
  shopifyProductId: text("shopify_product_id"),
  /** Persistent Printify product. Retirement deletes this product. */
  printifyProductId: text("printify_product_id"),
  /** Concept-studio draws: prompt, look, and per-draw cost. Null on imported PNGs. */
  generation: jsonb("generation").$type<CatalogueConceptGeneration>(),
  /** Which body parts the original design shows. Empty until publish or backfill. */
  poseNote: text("pose_note").notNull().default(""),
  /** Frames, borders, badges, and other non-pet graphics this design must keep. Empty until set. */
  keepElements: text("keep_elements").notNull().default(""),
  /** Extra My Pet prompt text for this design only. Null or blank leaves the prompt unchanged. */
  myPetDesignNotes: text("my_pet_design_notes"),
  /** When true, My Pet renders the pet in the design's ink colours instead of the photo coat. */
  inkOnly: boolean("ink_only").notNull().default(false),
  /** Per-design My Pet provider override. Null with model null = Use default. */
  myPetRenderProvider: text("my_pet_render_provider"),
  myPetRenderModel: text("my_pet_render_model"),
  /** Animal box in artwork space, plus the operator nudge. Null until detected. */
  petMask: jsonb("pet_mask").$type<{
    x: number;
    y: number;
    w: number;
    h: number;
    nudgeX: number;
    nudgeY: number;
    nudgeW: number;
    nudgeH: number;
    letteringOverlapsPet: boolean;
  } | null>(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("design_candidates_shop_status_idx").on(table.shopDomain, table.status),
]);

/** One catalogue-import drop. Rows stay here until each design is queued. */
export const catalogueImportBatches = pgTable("catalogue_import_batches", {
  id: varchar("id").primaryKey(),
  shopDomain: text("shop_domain").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const catalogueImportRows = pgTable("catalogue_import_rows", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  batchId: varchar("batch_id").notNull(),
  shopDomain: text("shop_domain").notNull(),
  filename: text("filename").notNull(),
  proposedFilename: text("proposed_filename"),
  contentHash: text("content_hash"),
  /** Staged PNG in the library. Written when the file is dropped, not at Create. */
  imagePath: text("image_path"),
  importStatus: text("import_status").notNull().default("drafted"),
  failureReason: text("failure_reason"),
  style: text("style").notNull().default(""),
  species: text("species").notNull().default(""),
  humourOperator: text("humour_operator").notNull().default(""),
  truth: text("truth").notNull().default(""),
  device: text("device").notNull().default(""),
  exactWording: text("exact_wording").notNull().default(""),
  source: text("source").notNull().default("draft"),
  lowConfidence: jsonb("low_confidence").$type<{ style: boolean; humourOperator: boolean }>(),
  selected: boolean("selected").notNull().default(true),
  acknowledgedWarnings: boolean("acknowledged_warnings").notNull().default(false),
  candidateId: varchar("candidate_id"),
  rowNumber: integer("row_number").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("catalogue_import_rows_batch_file_uidx").on(table.batchId, table.filename),
  index("catalogue_import_rows_shop_hash_idx").on(table.shopDomain, table.contentHash),
]);

/** One photograph: one scene (`panel_id`) and one garment colour. */
export const mockupPanels = pgTable("mockup_panels", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  panelId: text("panel_id").notNull(),
  productTypeId: integer("product_type_id").notNull(),
  view: text("view").notNull().default("front"),
  label: text("label").notNull(),
  garmentColor: text("garment_color").notNull(),
  garmentHex: text("garment_hex").notNull(),
  kind: text("kind").notNull(),
  storagePath: text("storage_path").notNull(),
  maskPath: text("mask_path").notNull(),
  maskSource: text("mask_source").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  printWidthOfH: decimal("print_width_of_h", { precision: 6, scale: 4 }).notNull().default("0.4415"),
  printHeightOfH: decimal("print_height_of_h", { precision: 6, scale: 4 }).notNull().default("0.5041"),
  printTopOfH: decimal("print_top_of_h", { precision: 6, scale: 4 }).notNull().default("0.2074"),
  printRotationDeg: decimal("print_rotation_deg", { precision: 6, scale: 2 }).notNull().default("0"),
  isDefault: boolean("is_default").notNull().default(false),
  uploadedBy: text("uploaded_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("mockup_panels_type_view_idx").on(table.productTypeId, table.view, table.panelId),
]);

/** Operator colour list for the mockup library. Not a Shopify or Printify variant. */
export const mockupLibraryColours = pgTable("mockup_library_colours", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  productTypeId: integer("product_type_id").notNull(),
  name: text("name").notNull(),
  printifyOptionId: integer("printify_option_id"),
  printifyTitle: text("printify_title").notNull(),
  hex: text("hex").notNull(),
  finish: text("finish").notNull(),
  /** Existing blank name to offer as a link. Never applied until the operator clicks. */
  linkStoredName: text("link_stored_name"),
  sortOrder: integer("sort_order").notNull().default(0),
  /** Off the grid, Studio, and the storefront until turned back on. The row stays. */
  active: boolean("active").notNull().default(true),
  /** Shopify colour taxonomy value, e.g. Green for Bay. Empty blocks publish. */
  shopifyBaseColor: text("shopify_base_color"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("mockup_library_colours_type_name_uidx").on(table.productTypeId, table.name),
]);

/** Scene and ticked colours for a candidate, including the studio fixture that is not a design_candidates row yet. */
export const catalogueCandidateChoices = pgTable("catalogue_candidate_choices", {
  candidateId: text("candidate_id").primaryKey(),
  panelId: text("panel_id"),
  selectedColors: jsonb("selected_colors").$type<Array<{ name: string; hex: string }>>().notNull().default(sql`'[]'::jsonb`),
  artworkPath: text("artwork_path"),
  /** Composites stored at approval. Promote uploads these and does not render again. */
  mockupImages: jsonb("mockup_images").$type<Array<{ name: string; hex: string; path: string }>>(),
  shopifyProductId: text("shopify_product_id"),
  printifyProductId: text("printify_product_id"),
  approvedAt: timestamp("approved_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Concept Board — operator-only ideation. Cheap thumbnails live in the
// mockup-library bucket (durable); these rows are the board, the feedback
// queue/log, and the per-brand picker. See shared/conceptBoard.ts.

/** One row per brand (catalogue shop domain). Holds the picker and the number counter. */
export const conceptBoardSettings = pgTable("concept_board_settings", {
  brand: text("brand").primaryKey(),
  /** Picker override. Null = CONCEPT_BOARD_IMAGE_MODEL. */
  model: text("model"),
  /** Picker override. Null = CONCEPT_BOARD_IMAGE_QUALITY, else low. */
  quality: text("quality"),
  /** house | structured — render prompt shape for cheap thumbnails. Null = house. */
  promptShape: text("prompt_shape"),
  nextNumber: integer("next_number").notNull().default(1),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const conceptBoardFamilies = pgTable("concept_board_families", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  name: text("name").notNull(),
  feedbackId: varchar("feedback_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("concept_board_families_brand_idx").on(table.brand, table.createdAt),
]);

export const conceptBoardConcepts = pgTable("concept_board_concepts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  /** Board number, unique per brand, never reused. */
  number: integer("number").notNull(),
  familyId: varchar("family_id").notNull(),
  parentId: varchar("parent_id"),
  feedbackId: varchar("feedback_id"),
  /** working | approved | dud | sent | dropped (board-made: failed craft check) */
  status: text("status").notNull().default("working"),
  brief: jsonb("brief").$type<ConceptBoardBrief>().notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** concept_board_formats.id the writer filed this under. */
  formatId: varchar("format_id"),
  /** 0–100 sales-likelihood score; null until the end-of-line pass runs. */
  score: integer("score"),
  scoreBreakdown: jsonb("score_breakdown"),
  /** One plain line for the owner, ≤16 words. */
  scoreWhy: text("score_why"),
  scoredAt: timestamp("scored_at"),
  /** Letter-by-letter craft check result (ConceptCraft). */
  craft: jsonb("craft"),
  /** real | stretch | filler | none */
  saying: text("saying"),
  sayingRecordId: varchar("saying_record_id"),
  /** Rights flag + reasons; clearedAt when the operator overrides (ConceptRights). */
  rights: jsonb("rights"),
  /** Why the board dropped it (e.g. spelling). Dropped rows never count as taste evidence. */
  dropReason: text("drop_reason"),
  /** Transparent PNG as returned by the model, in the mockup-library bucket. */
  artworkPath: text("artwork_path").notNull(),
  /** 512px webp for the grid, same bucket. */
  thumbPath: text("thumb_path").notNull(),
  model: text("model").notNull(),
  quality: text("quality").notNull(),
  size: text("size"),
  transparent: boolean("transparent"),
  usage: jsonb("usage"),
  /** Provider usage × pricing. Null when the model has no pricing map. */
  costUsd: decimal("cost_usd", { precision: 10, scale: 6 }),
  durationMs: integer("duration_ms"),
  viewedAt: timestamp("viewed_at"),
  /** queued | running | sent | failed. Null until Send to Design Studio. */
  sendStatus: text("send_status"),
  sendError: text("send_error"),
  sendAttempts: integer("send_attempts").notNull().default(0),
  /** design_candidates.id made by the premium re-render. */
  candidateId: varchar("candidate_id"),
  sentAt: timestamp("sent_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("concept_board_concepts_brand_number_uidx").on(table.brand, table.number),
  index("concept_board_concepts_brand_status_idx").on(table.brand, table.status),
  index("concept_board_concepts_send_idx").on(table.sendStatus),
]);

/** The feedback bar's queue and the session log in one table. */
export const conceptBoardFeedback = pgTable("concept_board_feedback", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  text: text("text").notNull(),
  /** new | edit | range */
  lever: text("lever").notNull(),
  targets: jsonb("targets").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
  requestedCount: integer("requested_count").notNull(),
  seedCandidateIds: jsonb("seed_candidate_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /**
   * One line per reference. An https URL, `library:{path}` (style only), or
   * `own:{parts}:{path}` when the upload is the operator's own design.
   * Parts are layout, lettering, pose. This is the record of which file was
   * marked own and which part it supplies.
   */
  referenceUrl: text("reference_url"),
  /** Style traits, plus kept-part descriptions when an own design supplies them. Plain text. */
  styleTraits: text("style_traits"),
  /** queued | running | done | failed | cancelled */
  status: text("status").notNull().default("queued"),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  error: text("error").notNull().default(""),
  /** Concept numbers this line produced, in order. */
  producedNumbers: jsonb("produced_numbers").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
  familyId: varchar("family_id"),
  /** Writer spend for this line (Anthropic). */
  writerCostUsd: decimal("writer_cost_usd", { precision: 10, scale: 6 }),
  /** Craft-check + score/saying/rights pass spend for this line (Anthropic). */
  passesCostUsd: decimal("passes_cost_usd", { precision: 10, scale: 6 }),
  startedAt: timestamp("started_at"),
  finishedAt: timestamp("finished_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("concept_board_feedback_brand_idx").on(table.brand, table.createdAt),
  index("concept_board_feedback_status_idx").on(table.status),
]);

/**
 * Taste file: one rule per row. The board proposes rules from repeated signals
 * (≥3 distinct feedback lines / verdicts); only approved rows reach the writer.
 */
export const conceptBoardTasteRules = pgTable("concept_board_taste_rules", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  text: text("text").notNull(),
  /** proposed | approved | rejected */
  status: text("status").notNull().default("proposed"),
  /** board | operator */
  source: text("source").notNull().default("board"),
  /** Evidence: feedback ids, concept numbers, candidate ids — whatever the proposal cited. */
  signals: jsonb("signals").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  signalCount: integer("signal_count").notNull().default(0),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("concept_board_taste_rules_brand_idx").on(table.brand, table.status),
]);

/**
 * Research sources. The runner may only ever reach domains whose row is
 * `approved`; proposed and removed rows never enter the allowlist.
 */
export const conceptBoardSources = pgTable("concept_board_sources", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  /** competitor | market | buyer_language */
  kind: text("kind").notNull(),
  /** Bare host, lowercase, no scheme or path. */
  domain: text("domain").notNull(),
  label: text("label").notNull().default(""),
  reason: text("reason").notNull().default(""),
  /** proposed | approved | removed */
  status: text("status").notNull().default("proposed"),
  /** board | operator */
  addedBy: text("added_by").notNull().default("board"),
  decidedAt: timestamp("decided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("concept_board_sources_brand_domain_uidx").on(table.brand, table.domain),
  index("concept_board_sources_brand_idx").on(table.brand, table.status),
]);

/** One research run per lane kick; summary is scrubbed to patterns only. */
export const conceptBoardResearchRuns = pgTable("concept_board_research_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  /** competitor | market | buyer_language */
  kind: text("kind").notNull(),
  sourceIds: jsonb("source_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** queued | running | done | failed */
  status: text("status").notNull().default("queued"),
  summary: text("summary").notNull().default(""),
  /** Best-sellers / listings observed this run (the hit-rate denominator). */
  observed: integer("observed").notNull().default(0),
  searches: integer("searches").notNull().default(0),
  costUsd: decimal("cost_usd", { precision: 10, scale: 6 }),
  error: text("error").notNull().default(""),
  attempts: integer("attempts").notNull().default(0),
  startedAt: timestamp("started_at"),
  heartbeatAt: timestamp("heartbeat_at"),
  finishedAt: timestamp("finished_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("concept_board_research_runs_brand_idx").on(table.brand, table.createdAt),
  index("concept_board_research_runs_status_idx").on(table.status),
]);

/**
 * Scrubbed research records. Competitor/market rows hold format + subject +
 * has_words + count only (text is always empty). Buyer-language rows keep text.
 */
export const conceptBoardResearchRecords = pgTable("concept_board_research_records", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  runId: varchar("run_id").notNull(),
  sourceId: varchar("source_id"),
  /** format_observation | subject_observation | saying | story */
  kind: text("kind").notNull(),
  formatId: varchar("format_id"),
  subject: text("subject").notNull().default(""),
  text: text("text").notNull().default(""),
  hasWords: boolean("has_words"),
  count: integer("count").notNull().default(1),
  note: text("note").notNull().default(""),
  url: text("url"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("concept_board_research_records_brand_idx").on(table.brand, table.kind),
  index("concept_board_research_records_run_idx").on(table.runId),
]);

/** Format taxonomy per brand. Seeded from STARTER_FORMATS; writer proposals land as `proposed`. */
export const conceptBoardFormats = pgTable("concept_board_formats", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  brand: text("brand").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  /** active | proposed | merged */
  status: text("status").notNull().default("active"),
  mergedInto: varchar("merged_into"),
  /** starter | board | operator */
  origin: text("origin").notNull().default("starter"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("concept_board_formats_brand_slug_uidx").on(table.brand, table.slug),
  index("concept_board_formats_brand_idx").on(table.brand, table.status),
]);

// My Pet — storefront pet-swap on a published Petposterous catalogue design. See
// shared/myPetSettings.ts for the prompt/caps logic that reads/writes these rows.

/** One row per shop. Seeded lazily with defaults on first read (see server/my-pet.ts). */
export const myPetSettings = pgTable("my_pet_settings", {
  shopDomain: text("shop_domain").primaryKey(),
  basePrompt: text("base_prompt").notNull(),
  /** { [artStyleId]: "tweak line" } — only non-blank styles are stored. */
  styleTweaks: jsonb("style_tweaks").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
  capPerListing: integer("cap_per_listing").notNull().default(2),
  capPerDay: integer("cap_per_day").notNull().default(20),
  capEmailBonus: integer("cap_email_bonus").notNull().default(2),
  /** Shop-currency minor units added to a new My Pet shadow. 0 leaves the catalogue price. */
  surchargeCents: integer("surcharge_cents").notNull().default(0),
  /**
   * Per-call Replicate parameters for the pet-swap image edit (Sunburst).
   * See shared/myPetSettings.ts → MyPetRenderParams. Defaults are the measured
   * Sunburst medium / 1024×1536 / transparent / png-90 / moderation-low combo
   * (~$0.05 and 20–25s per call). Editable on the admin settings page.
   */
  renderParams: jsonb("render_params")
    .$type<{
      quality: "low" | "medium" | "high";
      background: "transparent" | "opaque";
      size: string;
      outputFormat: "png" | "jpeg" | "webp";
      outputCompression: number;
      moderation: "low" | "auto";
    }>()
    .notNull()
    .default(
      sql`'{"quality":"medium","background":"transparent","size":"1024x1536","outputFormat":"png","outputCompression":90,"moderation":"low"}'::jsonb`,
    ),
  /** Shop default My Pet provider. Platform default is replicate. */
  renderProvider: text("render_provider").notNull().default("replicate"),
  /** Shop default My Pet model. Platform default is sunburst. */
  renderModel: text("render_model").notNull().default("sunburst"),
  /** { [artStyleId]: { provider, model } }. Missing style = Use default. */
  styleRenderRoutes: jsonb("style_render_routes").$type<Record<string, { provider: string; model: string }>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  /**
   * Generic Press code. Admin settings only — never copied onto a storefront
   * or cap-status payload. Null means redemption is off.
   */
  pressCode: text("press_code"),
  /** My Pet save / Press email. Null means "use this shop's default, then RESEND_FROM". */
  myPetEmailFromName: text("my_pet_email_from_name"),
  myPetEmailFromAddress: text("my_pet_email_from_address"),
  myPetEmailReplyTo: text("my_pet_email_reply_to"),
  /** Per-shop Meta CAPI. Default off until the merchant saves a pixel ID and token. */
  metaPixelEnabled: boolean("meta_pixel_enabled").notNull().default(false),
  metaPixelId: text("meta_pixel_id"),
  /** AES-256-GCM ciphertext. Never returned to the admin UI or storefront. */
  metaPixelCapiAccessToken: text("meta_pixel_capi_access_token"),
  metaPixelConfiguredAt: timestamp("meta_pixel_configured_at"),
});
export type MyPetSettingsRow = typeof myPetSettings.$inferSelect;

/** One uploaded shopper photo, keyed to their device cookie. Deleted after 7 days unless `orderId` is set. */
export const myPetPetPhotos = pgTable("my_pet_pet_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shopDomain: text("shop_domain").notNull(),
  /** Value of the signed device cookie — not a login identity. */
  deviceKey: text("device_key").notNull(),
  storagePath: text("storage_path").notNull(),
  /** Set once the design carrying this photo is purchased — exempts the row from the 7-day sweep. */
  orderId: text("order_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("my_pet_pet_photos_device_idx").on(table.shopDomain, table.deviceKey),
]);
export type MyPetPetPhoto = typeof myPetPetPhotos.$inferSelect;

/** One generated pet-swap render. Backs per-listing/per-day caps and the 30-day email-link preview. */
export const myPetRenders = pgTable("my_pet_renders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shopDomain: text("shop_domain").notNull(),
  deviceKey: text("device_key").notNull(),
  /** Caps combine cookie + IP (plan: "no login, cookie + IP") — this backs the IP-scoped half. */
  clientIp: text("client_ip"),
  shopifyProductId: text("shopify_product_id").notNull(),
  candidateId: text("candidate_id").notNull(),
  petPhotoId: varchar("pet_photo_id").notNull(),
  /** Edited (non-print-ready) preview artwork — storage path, not a public URL. */
  previewPath: text("preview_path").notNull(),
  /** generationJobs.id for the lightweight job created for this render (shadow mint + fulfillment hook). */
  jobId: varchar("job_id"),
  colorId: text("color_id"),
  sizeId: text("size_id"),
  durationMs: integer("duration_ms"),
  estimatedCostUsd: decimal("estimated_cost_usd", { precision: 10, scale: 4 }),
  /** Replicate prediction id (same as createGptImage2Prediction's returned id). For support audit. */
  replicatePredictionId: text("replicate_prediction_id"),
  /** Direct link to Replicate's prediction page (urls.get). Clickable from Railway logs / admin. */
  replicatePredictionUrl: text("replicate_prediction_url"),
  /** Set when a Shopify order containing this render is paid. Enables order → render reverse lookup. */
  shopifyOrderId: text("shopify_order_id"),
  /** Human-readable order name ("#1234") — easier for merchants searching by what the customer quotes. */
  shopifyOrderName: text("shopify_order_name"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("my_pet_renders_device_product_idx").on(table.shopDomain, table.deviceKey, table.shopifyProductId),
  index("my_pet_renders_device_day_idx").on(table.shopDomain, table.deviceKey, table.createdAt),
  index("my_pet_renders_ip_product_idx").on(table.shopDomain, table.clientIp, table.shopifyProductId),
  index("my_pet_renders_ip_day_idx").on(table.shopDomain, table.clientIp, table.createdAt),
  index("my_pet_renders_order_idx").on(table.shopDomain, table.shopifyOrderId),
]);
export type MyPetRender = typeof myPetRenders.$inferSelect;

/**
 * One My Pet generation that keeps running after the browser disconnects.
 * A row here is not a free-design credit. Only a saved my_pet_renders row is.
 */
export const myPetGenerationRuns = pgTable("my_pet_generation_runs", {
  id: varchar("id").primaryKey(),
  shopDomain: text("shop_domain").notNull(),
  deviceKey: text("device_key").notNull(),
  shopifyProductId: text("shopify_product_id").notNull(),
  photoId: text("photo_id").notNull(),
  status: text("status").notNull().default("running"),
  result: jsonb("result").$type<Record<string, unknown> | null>(),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
  /** Source catalogue candidate. Null on runs that predate prompt logging. */
  candidateId: text("candidate_id"),
  /** Exact prompt string sent to the image model, or the prompt that would have been sent. */
  finalPrompt: text("final_prompt"),
  /** Labelled parts in concatenation order. */
  promptBreakdown: jsonb("prompt_breakdown").$type<Array<{ order: number; key: string; label: string; source: string; text: string }> | null>(),
  renderModel: text("render_model"),
  renderQuality: text("render_quality"),
  sourceDesignHandle: text("source_design_handle"),
  sourceDesignProductId: text("source_design_product_id"),
}, (table) => [
  index("my_pet_generation_runs_device_idx").on(table.shopDomain, table.deviceKey, table.shopifyProductId, table.status),
  index("my_pet_generation_runs_shop_created_idx").on(table.shopDomain, table.createdAt),
]);
export type MyPetGenerationRun = typeof myPetGenerationRuns.$inferSelect;

/** One email-save token. Grants the per-product email bonus and resolves the save-by-email link for 30 days. */
export const myPetEmailCaptures = pgTable("my_pet_email_captures", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shopDomain: text("shop_domain").notNull(),
  deviceKey: text("device_key").notNull(),
  shopifyProductId: text("shopify_product_id").notNull(),
  renderId: varchar("render_id").notNull(),
  email: text("email").notNull(),
  marketingConsent: boolean("marketing_consent").notNull().default(false),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("my_pet_email_captures_device_product_idx").on(table.shopDomain, table.deviceKey, table.shopifyProductId),
]);
export type MyPetEmailCapture = typeof myPetEmailCaptures.$inferSelect;

/**
 * One Press-code redemption per shop per normalized email.
 * `granted` is a snapshot of the Email bonus at redeem time. `spent` is the
 * shop-wide balance still to be wired into generation (not per product).
 * `deviceKey` is the only browser that will be allowed to spend it.
 */
export const myPetPressBalances = pgTable("my_pet_press_balances", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  shopDomain: text("shop_domain").notNull(),
  emailNormalized: text("email_normalized").notNull(),
  deviceKey: text("device_key").notNull(),
  granted: integer("granted").notNull(),
  spent: integer("spent").notNull().default(0),
  clientIp: text("client_ip"),
  /** Product page they were on. Does not limit where the balance can be spent. */
  contextProductId: text("context_product_id"),
  /** sent | skipped | failed — Klaviyo is best-effort and never blocks the grant. */
  klaviyoStatus: text("klaviyo_status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("my_pet_press_balances_shop_email_uidx").on(table.shopDomain, table.emailNormalized),
  index("my_pet_press_balances_shop_device_idx").on(table.shopDomain, table.deviceKey),
]);
export type MyPetPressBalance = typeof myPetPressBalances.$inferSelect;

/** Failed and successful redeem tries, for the per-IP hourly lock. The code is never stored. */
export const myPetPressRedeemAttempts = pgTable("my_pet_press_redeem_attempts", {
  id: serial("id").primaryKey(),
  shopDomain: text("shop_domain").notNull(),
  clientIp: text("client_ip").notNull().default(""),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("my_pet_press_redeem_attempts_ip_idx").on(table.shopDomain, table.clientIp, table.createdAt),
]);

// Design Products — permanent, browsable Shopify products merchants publish from a saved
// My Designs studio design (generationJobs row). Unlike publishedProducts/customizerDesigns
// (ephemeral shadow SKUs for a single anonymous customer's cart), these are real catalog
// listings with a full size/color variant set, owned by the merchant, auto-fulfilled via
// the same artwork + placement stored on the source generation job. Plan-limited (see
// PLAN_DESIGN_PRODUCT_LIMITS in server/customizer-plans.ts) — only `status: "active"` rows
// count against that limit; "inactive" rows stay in the library unpublished (Shopify draft).
export const designProducts = pgTable("design_products", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  merchantId: varchar("merchant_id").notNull(),
  shop: text("shop").notNull(),
  jobId: varchar("job_id").notNull(),              // generationJobs.id — source artwork + placement
  productTypeId: integer("product_type_id"),
  shopifyProductId: text("shopify_product_id"),
  /** Persistent Printify product (NOT a temp/deleted one) — holds the print-ready artwork in
   *  the merchant's own Printify account and is the order-time fulfillment target. Null if
   *  Printify product creation failed at publish time (listing still exists as a Shopify draft). */
  printifyProductId: text("printify_product_id"),
  handle: text("handle"),
  title: text("title").notNull(),
  status: text("status").notNull().default("active"), // active | inactive
  /** Storefront My Pet button. New rows default on. False hides the button. */
  myPetEnabled: boolean("my_pet_enabled").notNull().default(true),
  /** Legacy marker from the short-lived hoist of M to variant position 1. */
  defaultSizeBackfilled: boolean("default_size_backfilled").notNull().default(false),
  /** Size option values and variant positions are back in XS–3XL order. */
  sizeOrderRestored: boolean("size_order_restored").notNull().default(false),
  /** { [shopifyVariantId]: { sizeId, colorId, printifyVariantId } } */
  variantMap: json("variant_map"),
  mockupUrls: json("mockup_urls"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertDesignProductSchema = createInsertSchema(designProducts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type DesignProduct = typeof designProducts.$inferSelect;
export type InsertDesignProduct = z.infer<typeof insertDesignProductSchema>;

// Design Product Events — lightweight sales/ATC analytics for design products, backing the
// My Orders stats dashboard. Populated from the orders/paid webhook (sale) and carts
// create/update webhooks (atc), matched by design_products.variantMap.
export const designProductEvents = pgTable("design_product_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  designProductId: varchar("design_product_id").notNull(),
  eventType: text("event_type").notNull(),          // sale | atc
  quantity: integer("quantity").notNull().default(1),
  amountCents: integer("amount_cents"),              // only set for "sale" events
  shopifyOrderId: text("shopify_order_id"),          // set for "sale" events
  cartToken: text("cart_token"),                     // set for "atc" events (dedupe key)
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertDesignProductEventSchema = createInsertSchema(designProductEvents).omit({
  id: true,
  createdAt: true,
});
export type DesignProductEvent = typeof designProductEvents.$inferSelect;
export type InsertDesignProductEvent = z.infer<typeof insertDesignProductEventSchema>;

// Credit transactions
export const creditTransactions = pgTable("credit_transactions", {
  id: serial("id").primaryKey(),
  customerId: varchar("customer_id").notNull(),
  type: text("type").notNull(),
  amount: integer("amount").notNull(),
  priceInCents: integer("price_in_cents"),
  orderId: integer("order_id"),
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertCreditTransactionSchema = createInsertSchema(creditTransactions).omit({
  id: true,
  createdAt: true,
});
export type CreditTransaction = typeof creditTransactions.$inferSelect;
export type InsertCreditTransaction = z.infer<typeof insertCreditTransactionSchema>;

// Product size configurations for Blueprint 540
// Each size generates at its true aspect ratio for proper framing
export const PRINT_SIZES = [
  { id: "11x14", name: '11" x 14"', width: 11, height: 14, aspectRatio: "11:14", genWidth: 880, genHeight: 1120 },
  { id: "12x16", name: '12" x 16"', width: 12, height: 16, aspectRatio: "3:4", genWidth: 768, genHeight: 1024 },
  { id: "16x20", name: '16" x 20"', width: 16, height: 20, aspectRatio: "4:5", genWidth: 896, genHeight: 1120 },
  { id: "20x30", name: '20" x 30"', width: 20, height: 30, aspectRatio: "2:3", genWidth: 768, genHeight: 1152 },
  { id: "16x16", name: '16" x 16"', width: 16, height: 16, aspectRatio: "1:1", genWidth: 1024, genHeight: 1024 },
] as const;

export const FRAME_COLORS = [
  { id: "black", name: "Black", hex: "#1a1a1a" },
  { id: "white", name: "White", hex: "#f5f5f5" },
] as const;

/** Treatment-only Opinionated sub-style. Intent to render words lives on the style layer. */
export const OPINIONATED_TYPEWRITER_FRAGMENT =
  "Typewriter lettering — monospaced characters with even mechanical spacing, struck-ink texture with slight uneven inking and small imperfections, as if typed on paper with an old manual typewriter.";

// IMPORTANT: Style presets are categorized by product type
// Decor styles create full-bleed, edge-to-edge artwork for prints and wall art
// Apparel styles create centered graphics/motifs suitable for t-shirts, etc.
export const STYLE_PRESETS = [
  // Universal - works for all product types
  { id: "none", name: "No Style (Custom Prompt)", promptPrefix: "", category: "all" },
  
  // Decor Artwork - Full-bleed styles for prints, posters, wall art
  { id: "royal-pet", name: "Royal Pet Portrait", promptPrefix: "Transform this pet into a regal royal portrait from the 1800s, dressed in elegant period clothing with an ornate aristocratic backdrop filling the entire canvas. The portrait should look like a classic oil painting of nobility with the background extending to all edges. Create full-bleed artwork of", category: "decor" },
  { id: "watercolor", name: "Watercolor", promptPrefix: "A beautiful full-bleed watercolor painting that fills the entire canvas edge-to-edge, with the colors and brushwork extending to all edges of", category: "decor", backgroundSelectorEnabled: true, defaultBackgroundColor: "#FFFFFF" },
  { id: "oil-painting", name: "Oil Painting", promptPrefix: "A classic full-bleed oil painting in the style of impressionism that fills the entire canvas with rich brushstrokes extending to all edges of", category: "decor" },
  { id: "pop-art", name: "Pop Art", promptPrefix: "A vibrant full-bleed pop art illustration in the style of Andy Warhol that fills the entire canvas with bold colors reaching all edges of", category: "decor" },
  {
    id: "minimal-line",
    name: "Minimalist",
    promptPrefix: MINIMAL_LINE_DECOR_STYLE,
    category: "all",
    promptPlaceholder: ART_STYLE_VERBATIM_PLACEHOLDER,
    generationQuality: "low",
  },
  { id: "abstract", name: "Abstract", promptPrefix: "A full-bleed abstract modern art piece with bold colors filling the entire canvas edge-to-edge representing", category: "decor" },
  { id: "vintage-poster", name: "Vintage Poster", promptPrefix: "A full-bleed vintage travel illustration in classic Art Deco advertising-lithograph style (flat color fields, bold graphic shapes, period typography) that fills the entire canvas edge-to-edge in the canvas orientation — wider-than-tall when the canvas is landscape, taller-than-wide when portrait — with color and scene extending to all edges of", category: "decor" },
  { id: "photorealistic", name: "Photorealistic", promptPrefix: "A photorealistic full-bleed high-quality image that fills the entire canvas with the scene extending to all edges of", category: "decor" },
  
  // Apparel Artwork - Centered vector graphics for t-shirts, hoodies, etc.
  // All apparel styles use #FF00FF hot pink chroma key background for precise removal
  // baseImageUrl: optional style reference image sent to AI alongside customer's own reference
  {
    id: "free-4-all",
    name: "Free 4 All",
    promptPrefix: "",
    category: "apparel",
    promptPlaceholder: "Your prompt will have no base style applied. Describe your design freely...",
    backgroundSelectorEnabled: true,
    defaultBackgroundColor: "none",
  },
  {
    id: "pattern-maker",
    name: "Pattern Maker",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME["pattern maker"],
    category: "all",
    outputMode: "floating",
    promptPlaceholder: "Describe your pattern idea (e.g. tiny tacos and hot sauce bottles)",
  },
  {
    id: "opinionated",
    name: "Opinionated Text",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME.opinionated,
    category: "apparel",
    promptPlaceholder: "Write your text here (up to 6 words)",
    userSlotSchema: literalUserSlotSchema(6),
    options: {
      label: "Choose Layout",
      required: true,
      choices: [
        { id: "retro", name: "Retro", promptFragment: "vintage worn letterpress typography, aged poster feel, distressed texture", baseImageUrl: "" },
        { id: "bold", name: "Bold", promptFragment: "heavy block type, maximum impact, ultra-thick sans-serif, stacked layout", baseImageUrl: "" },
        { id: "street", name: "Street", promptFragment: "graffiti spray paint urban style, drip effects, raw street art typography", baseImageUrl: "" },
        { id: "minimal", name: "Minimal", promptFragment: "clean modern sans-serif, simple layout, balanced whitespace, understated elegance", baseImageUrl: "" },
        { id: "handwritten", name: "Handwritten", promptFragment: "casual hand-lettered script, organic brush strokes, personal handwriting feel", baseImageUrl: "" },
        { id: "typewriter", name: "Typewriter", promptFragment: OPINIONATED_TYPEWRITER_FRAGMENT, baseImageUrl: "" },
      ],
    },
  },
  {
    id: "quotes",
    name: "Quotes",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME.quotes,
    category: "apparel",
    promptPlaceholder: QUOTES_PLACEHOLDER,
    options: {
      label: "Quote Style",
      required: true,
      choices: [
        { id: "profound", name: "Profound", promptFragment: QUOTES_TREATMENTS.profound, baseImageUrl: "" },
        { id: "quirky", name: "Quirky", promptFragment: QUOTES_TREATMENTS.quirky, baseImageUrl: "" },
        { id: "weird", name: "Weird", promptFragment: QUOTES_TREATMENTS.weird, baseImageUrl: "" },
        { id: "funny", name: "Funny", promptFragment: QUOTES_TREATMENTS.funny, baseImageUrl: "" },
      ],
    },
  },
  {
    id: "pet-portraits",
    name: "Pet Portraits",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME["pet portraits"],
    category: "apparel",
    promptPlaceholder: "What's the pet's name?",
    options: {
      label: "Portrait Style",
      required: true,
      choices: [
        { id: "king", name: "King", promptFragment: "dressed as a majestic king with crown and royal robes", baseImageUrl: "" },
        { id: "queen", name: "Queen", promptFragment: "dressed as an elegant queen with tiara and royal gown", baseImageUrl: "" },
        { id: "red-carpet", name: "Red Carpet", promptFragment: "dressed in glamorous red carpet fashion, celebrity style", baseImageUrl: "" },
        { id: "ramen-bowl", name: "Ramen Bowl", promptFragment: "sitting in a ramen bowl, surrounded by noodles and chopsticks", baseImageUrl: "" },
        { id: "mugshot", name: "Mugshot", promptFragment: "in a funny police mugshot lineup, holding a name placard", baseImageUrl: "" },
      ],
    },
  },
  {
    id: "centered-graphic",
    name: "Centered Graphic",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME["centered graphic"],
    category: "all",
    outputMode: "floating",
    promptPlaceholder: "Describe your centered graphic (e.g. scary bear standing up, vintage skull, geometric wolf)",
  },
  {
    id: "illustrated-motif",
    name: "Illustrated Motif",
    promptPrefix: APPAREL_CHROMA_STYLE_BY_NAME["illustrated motif"],
    category: "all",
    outputMode: "floating",
    promptPlaceholder: "Describe your illustrated motif (e.g. scary grizzly bear standing up, retro robot, floral skull)",
  },
  {
    id: "vintage-print",
    name: "Vintage Print",
    promptPrefix: VINTAGE_PRINT_STYLE,
    category: "all",
    outputMode: "floating",
    promptPlaceholder: ART_STYLE_VERBATIM_PLACEHOLDER,
    generationQuality: "medium",
  },
  {
    id: "one-color-print",
    name: "One-Color Print",
    promptPrefix: ONE_COLOR_PRINT_STYLE,
    category: "all",
    outputMode: "floating",
    promptPlaceholder: ART_STYLE_VERBATIM_PLACEHOLDER,
    generationQuality: "low",
  },
  {
    id: "retro-sunset-stack",
    name: "Retro Sunset Stack",
    promptPrefix: RETRO_SUNSET_STACK_STYLE,
    category: "all",
    outputMode: "floating",
    promptPlaceholder: ART_STYLE_VERBATIM_PLACEHOLDER,
    generationQuality: "medium",
  },
  {
    id: "playful-cartoon",
    name: "Playful Cartoon",
    promptPrefix: PLAYFUL_CARTOON_STYLE,
    category: "all",
    outputMode: "floating",
    promptPlaceholder: ART_STYLE_VERBATIM_PLACEHOLDER,
    generationQuality: "low",
  },

  // Decor Pet Portraits - Full-bleed scenic versions (no chroma key needed)
  {
    id: "pet-portraits-decor",
    name: "Pet Portraits",
    promptPrefix: "A beautifully detailed full-bleed pet portrait illustration that fills the entire canvas edge-to-edge, rich artistic style with a complete scenic background, of",
    category: "decor",
    promptPlaceholder: "What's the pet's name?",
    options: {
      label: "Portrait Style",
      required: true,
      choices: [
        { id: "king", name: "King", promptFragment: "dressed as a majestic king with crown and royal robes, seated on an ornate throne in a grand palace hall", baseImageUrl: "" },
        { id: "queen", name: "Queen", promptFragment: "dressed as an elegant queen with tiara and royal gown, in a luxurious palace garden setting", baseImageUrl: "" },
        { id: "red-carpet", name: "Red Carpet", promptFragment: "dressed in glamorous red carpet fashion with paparazzi camera flashes and velvet rope backdrop", baseImageUrl: "" },
        { id: "ramen-bowl", name: "Ramen Bowl", promptFragment: "sitting in a giant ramen bowl surrounded by noodles, chopsticks, and steam in a cozy Japanese ramen shop", baseImageUrl: "" },
        { id: "mugshot", name: "Mugshot", promptFragment: "in a funny police mugshot lineup holding a name placard, against a height chart wall background", baseImageUrl: "" },
      ],
    },
  },
] as const;

export type StyleOptionsBlob = {
  label?: string;
  required?: boolean;
  choices?: Array<{
    id?: string;
    name?: string;
    promptFragment?: string;
    baseImageUrl?: string;
    baseImageUrls?: string[];
  }>;
};

/** Keep merchant-saved options, append any catalog choices the DB row is missing (e.g. Typewriter). */
export function mergeCatalogStyleOptions(
  dbOptions: StyleOptionsBlob | null | undefined,
  hardcodedOptions: StyleOptionsBlob | null | undefined,
): StyleOptionsBlob | null {
  if (!dbOptions) return hardcodedOptions ?? null;
  const catalog = hardcodedOptions?.choices || [];
  if (catalog.length === 0) return dbOptions;
  const have = new Set((dbOptions.choices || []).map((c) => String(c?.id || "")));
  const extras = catalog.filter((c) => c?.id && !have.has(String(c.id)));
  if (extras.length === 0) return dbOptions;
  return { ...dbOptions, choices: [...(dbOptions.choices || []), ...extras] };
}

export type PrintSize = typeof PRINT_SIZES[number];
export type FrameColor = typeof FRAME_COLORS[number];
export type StylePreset = typeof STYLE_PRESETS[number];

export type PrintShape = "rectangle" | "square" | "circle";
export type DesignerType = "framed-print" | "pillow" | "mug" | "apparel" | "generic";

export interface DesignerConfig {
  id: number;
  name: string;
  description: string | null;
  printifyBlueprintId: number | null;
  aspectRatio: string;
  printShape: PrintShape;
  printAreaWidth: number | null;
  printAreaHeight: number | null;
  bleedMarginPercent: number;
  designerType: DesignerType;
  hasPrintifyMockups: boolean;
  sizes: Array<{
    id: string;
    name: string;
    width: number;
    height: number;
    aspectRatio?: string;
  }>;
  frameColors: Array<{
    id: string;
    name: string;
    hex: string;
  }>;
  canvasConfig: {
    maxDimension: number;
    width: number;
    height: number;
    safeZoneMargin: number;
  };
}

// Cached masked panel images for AOP products (e.g., leggings)
// Pre-renders the SVG sew patterns with clipping masks applied, stored as PNG data URLs
// Keyed by blueprint ID + panel name, generated once and reused for all designs
export const cachedPanelImages = pgTable("cached_panel_images", {
  id: serial("id").primaryKey(),
  blueprintId: integer("blueprint_id").notNull(), // Printify blueprint ID (e.g., 1050 for leggings)
  panelName: text("panel_name").notNull(), // e.g., "left_leg", "right_leg"
  panelWidth: integer("panel_width").notNull(), // Rendered width in pixels
  panelHeight: integer("panel_height").notNull(), // Rendered height in pixels
  imageDataUrl: text("image_data_url").notNull(), // PNG as data URL
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertCachedPanelImageSchema = createInsertSchema(cachedPanelImages).omit({
  id: true,
  createdAt: true,
});
export type CachedPanelImage = typeof cachedPanelImages.$inferSelect;
export type InsertCachedPanelImage = z.infer<typeof insertCachedPanelImageSchema>;

// Internal AOP calibration captures. These are debug/training artifacts only;
// they are never published to Shopify and should not affect customer flows.
export const aopCalibrationRuns = pgTable("aop_calibration_runs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  productTypeId: integer("product_type_id"),
  blueprintId: integer("blueprint_id").notNull(),
  providerId: integer("provider_id").notNull(),
  variantId: integer("variant_id"),
  size: text("size"),
  status: text("status").notNull().default("pending"),
  printifyProductId: text("printify_product_id"),
  printifyMockupUrls: jsonb("printify_mockup_urls"),
  printAreasPayload: jsonb("print_areas_payload"),
  exportUrl: text("export_url"),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("aop_calibration_runs_product_type_idx").on(table.productTypeId),
  index("aop_calibration_runs_created_idx").on(table.createdAt),
]);

export const aopCalibrationPanels = pgTable("aop_calibration_panels", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: varchar("run_id").notNull().references(() => aopCalibrationRuns.id, { onDelete: "cascade" }),
  panelKey: text("panel_key").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  calibrationImageUrl: text("calibration_image_url").notNull(),
  placement: jsonb("placement"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("aop_calibration_panels_run_idx").on(table.runId),
  index("aop_calibration_panels_panel_key_idx").on(table.panelKey),
]);

export const insertAopCalibrationRunSchema = createInsertSchema(aopCalibrationRuns).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type AopCalibrationRun = typeof aopCalibrationRuns.$inferSelect;
export type InsertAopCalibrationRun = z.infer<typeof insertAopCalibrationRunSchema>;

export const insertAopCalibrationPanelSchema = createInsertSchema(aopCalibrationPanels).omit({
  id: true,
  createdAt: true,
});
export type AopCalibrationPanel = typeof aopCalibrationPanels.$inferSelect;
export type InsertAopCalibrationPanel = z.infer<typeof insertAopCalibrationPanelSchema>;

export const aopProjectionMaps = pgTable("aop_projection_maps", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  productTypeId: integer("product_type_id"),
  blueprintId: integer("blueprint_id").notNull(),
  providerId: integer("provider_id").notNull(),
  size: text("size"),
  mapJson: jsonb("map_json").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("aop_projection_maps_product_type_idx").on(table.productTypeId),
  index("aop_projection_maps_blueprint_provider_idx").on(table.blueprintId, table.providerId),
  index("aop_projection_maps_created_idx").on(table.createdAt),
]);

export const insertAopProjectionMapSchema = createInsertSchema(aopProjectionMaps).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type AopProjectionMap = typeof aopProjectionMaps.$inferSelect;
export type InsertAopProjectionMap = z.infer<typeof insertAopProjectionMapSchema>;

// Audit + idempotency record for flat/mesh on-the-fly print files pushed to
// Printify at order time. One row per (shopify order line / test submission).
// `idempotencyKey` mirrors the credit-ledger idempotency pattern:
//   - live  : shopify-order-fulfill:{orderId}:{lineId}
//   - test  : flat-test-order:{productTypeId}:{designId}:{timestamp}
// `status`: pending → submitted | failed | skipped
//   skipped = the line was resolved but is not an eligible flat/mesh on-the-fly
//             product (mixed carts / normal products / AOP), recorded for audit.
export const flatOrderSubmissions = pgTable("flat_order_submissions", {
  id: serial("id").primaryKey(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  shop: text("shop"),
  shopifyOrderId: text("shopify_order_id"),
  shopifyLineId: text("shopify_line_id"),
  designId: text("design_id"),
  productTypeId: integer("product_type_id"),
  printifyShopId: text("printify_shop_id"),
  printifyOrderId: text("printify_order_id"),
  status: text("status").notNull().default("pending"),
  sentToProduction: boolean("sent_to_production").notNull().default(false),
  isTest: boolean("is_test").notNull().default(false),
  printFileUrls: jsonb("print_file_urls"),
  /** Bucket paths for My Pet print files. Signed URLs are minted at submit time and are not stored. */
  printFilePaths: jsonb("print_file_paths"),
  attemptCount: integer("attempt_count").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at"),
  error: text("error"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("flat_order_submissions_order_idx").on(table.shopifyOrderId),
  index("flat_order_submissions_product_type_idx").on(table.productTypeId),
]);

export const insertFlatOrderSubmissionSchema = createInsertSchema(flatOrderSubmissions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type FlatOrderSubmission = typeof flatOrderSubmissions.$inferSelect;
export type InsertFlatOrderSubmission = z.infer<typeof insertFlatOrderSubmissionSchema>;

/** Platform-curated Printify catalog tags (operator UI — no deploy to add products). */
export const platformCatalogBlueprints = pgTable("platform_catalog_blueprints", {
  printifyBlueprintId: integer("printify_blueprint_id").primaryKey(),
  label: text("label").notNull(),
  brand: text("brand"),
  category: text("category"),
  /** printify = Printify mockup API; flat | aop = platform calibration queue; blocked = deny */
  kind: text("kind").notNull(),
  /** draft until operator publishes calibration; printify tags publish immediately */
  status: text("status").notNull().default("draft"),
  panelMappingTemplate: text("panel_mapping_template"),
  /** auto | flat | aop | printify — how merchants preview in the editor */
  storefrontMockupMode: text("storefront_mockup_mode"),
  /** auto | standard | flat | aop | tote_folded_v1 — how print files are built */
  fulfillmentLayout: text("fulfillment_layout"),
  /** When true, allow flat catalog tag/harvest despite (AOP) in the Printify title */
  forceFlatHarvest: boolean("force_flat_harvest").notNull().default(false),
  /** Procedural woven-fabric texture on flat mockups. Null = blueprint default (tapestry 1649 on). */
  fabricWeaveTexture: boolean("fabric_weave_texture"),
  notes: text("notes"),
  taggedAt: timestamp("tagged_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const insertPlatformCatalogBlueprintSchema = createInsertSchema(platformCatalogBlueprints).omit({
  taggedAt: true,
  updatedAt: true,
});
export type PlatformCatalogBlueprint = typeof platformCatalogBlueprints.$inferSelect;
export type InsertPlatformCatalogBlueprint = z.infer<typeof insertPlatformCatalogBlueprintSchema>;

// ── Creator Marketplace ───────────────────────────────────────────────────────

/** Global platform key/value config (e.g. AI_GENERATION_COST_USD). */
export const platformConfig = pgTable("platform_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type PlatformConfigRow = typeof platformConfig.$inferSelect;

/**
 * First-class creator / beta merchant identity.
 * Subdomain storefronts resolve to this row; attribution never depends on URL alone.
 */
export const creators = pgTable(
  "creators",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    username: text("username").notNull(),
    previousUsername: text("previous_username"),
    subdomain: text("subdomain").notNull(),
    displayName: text("display_name").notNull(),
    email: text("email").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    socialPlatform: text("social_platform"),
    socialUsername: text("social_username"),
    socialUrl: text("social_url"),
    socials: jsonb("socials").$type<Array<{ platform: string; username: string; url?: string | null }>>(),
    followerCount: integer("follower_count"),
    niche: text("niche"),
    audienceDescription: text("audience_description"),
    profileImageUrl: text("profile_image_url"),
    bio: text("bio"),
    status: text("status").notNull().default("application"),
    creatorType: text("creator_type").notNull().default("creator"),
    shopDomain: text("shop_domain"),
    onboardingStatus: text("onboarding_status").notNull().default("pending"),
    onboardingChecklist: jsonb("onboarding_checklist").$type<Record<string, boolean>>(),
    branding: jsonb("branding").$type<Record<string, unknown>>(),
    betaStartAt: timestamp("beta_start_at"),
    betaEndAt: timestamp("beta_end_at"),
    freeGensPerCustomer: integer("free_gens_per_customer").notNull().default(2),
    monthlyGenerationAllowance: integer("monthly_generation_allowance").notNull().default(250),
    generationMonth: text("generation_month"),
    monthlyGenerationsUsed: integer("monthly_generations_used").notNull().default(0),
    /** Admin alert already sent for the current over-floor episode. */
    trafficFloorAlertOpen: boolean("traffic_floor_alert_open").notNull().default(false),
    overageCap: integer("overage_cap").notNull().default(0),
    shareBasis: text("share_basis").notNull().default("net_contribution"),
    /** revenue_share | flat_per_item. Existing rows stay revenue_share. */
    payoutMode: text("payout_mode").notNull().default("revenue_share"),
    /** USD cents per eligible garment. Used only when payoutMode is flat_per_item. */
    flatPerItemCents: integer("flat_per_item_cents").notNull().default(500),
    revenueShareCreatorPct: integer("revenue_share_creator_pct").notNull().default(100),
    revenueShareAasPct: integer("revenue_share_aas_pct").notNull().default(0),
    /** Ad-channel creator share. Null uses revenueShareCreatorPct. */
    revenueShareCreatorPctAd: integer("revenue_share_creator_pct_ad"),
    /** Shopify discount code for Petposterous referral. Null until provisioned. */
    discountCode: text("discount_code"),
    /** Shop domain → Shopify discount node id, so a retry does not mint a second code. */
    discountShopifyIds: jsonb("discount_shopify_ids").$type<Record<string, string>>(),
    agreementStatus: text("agreement_status"),
    agreementStartAt: timestamp("agreement_start_at"),
    agreementEndAt: timestamp("agreement_end_at"),
    emailAutomationToggles: jsonb("email_automation_toggles").$type<Record<string, boolean>>(),
    applicationId: varchar("application_id"),
    /** Creator Portal OTP (Phase 6) — cleared after verify. */
    otpCode: text("otp_code"),
    otpExpiresAt: timestamp("otp_expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creators_username_uidx").on(table.username),
    uniqueIndex("creators_subdomain_uidx").on(table.subdomain),
    uniqueIndex("creators_discount_code_uidx").on(table.discountCode),
    index("creators_status_idx").on(table.status),
    index("creators_email_idx").on(table.email),
  ],
);

export type Creator = typeof creators.$inferSelect;

export const creatorApplications = pgTable(
  "creator_applications",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    email: text("email").notNull(),
    socialPlatform: text("social_platform").notNull(),
    socialUsername: text("social_username").notNull(),
    socialUrl: text("social_url"),
    socials: jsonb("socials").$type<Array<{ platform: string; username: string; url?: string | null }>>(),
    followerCount: integer("follower_count"),
    niche: text("niche").notNull(),
    audienceDescription: text("audience_description"),
    hasShopifyStore: boolean("has_shopify_store").notNull().default(false),
    shopifyStoreUrl: text("shopify_store_url"),
    interestedProducts: text("interested_products"),
    preferredCategory: text("preferred_category"),
    whyParticipate: text("why_participate"),
    expectedReach: text("expected_reach"),
    additionalInfo: text("additional_info"),
    applyTrack: text("apply_track").notNull().default("creator"),
    payoutMethod: text("payout_method"),
    payoutDetail: text("payout_detail"),
    termsAcceptedAt: timestamp("terms_accepted_at"),
    /** Requested public shop name — source of the URL handle, not the legal name. */
    shopName: text("shop_name"),
    status: text("status").notNull().default("submitted"),
    assignedUsername: text("assigned_username"),
    creatorId: varchar("creator_id"),
    adminNotes: text("admin_notes"),
    reviewedAt: timestamp("reviewed_at"),
    reviewedBy: text("reviewed_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("creator_applications_status_idx").on(table.status),
    index("creator_applications_email_idx").on(table.email),
    index("creator_applications_created_idx").on(table.createdAt),
  ],
);

export type CreatorApplication = typeof creatorApplications.$inferSelect;

export const creatorCustomizerPages = pgTable(
  "creator_customizer_pages",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id").notNull(),
    customizerPageId: varchar("customizer_page_id").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    titleOverride: text("title_override"),
    descriptionOverride: text("description_override"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_customizer_pages_uidx").on(table.creatorId, table.customizerPageId),
    index("creator_customizer_pages_creator_idx").on(table.creatorId),
  ],
);

export const creatorSessions = pgTable(
  "creator_sessions",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
    landingPath: text("landing_path"),
    referrer: text("referrer"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmContent: text("utm_content"),
    device: text("device"),
    country: text("country"),
  },
  (table) => [
    index("creator_sessions_creator_idx").on(table.creatorId, table.lastSeenAt),
  ],
);

export const creatorEvents = pgTable(
  "creator_events",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id").notNull(),
    sessionId: varchar("session_id"),
    eventType: text("event_type").notNull(),
    customizerPageId: varchar("customizer_page_id"),
    productTypeId: integer("product_type_id"),
    generationJobId: varchar("generation_job_id"),
    stylePreset: text("style_preset"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("creator_events_creator_idx").on(table.creatorId, table.createdAt),
    index("creator_events_type_idx").on(table.creatorId, table.eventType, table.createdAt),
  ],
);

export const creatorCustomerFreeGens = pgTable(
  "creator_customer_free_gens",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id").notNull(),
    customerId: text("customer_id").notNull(),
    used: integer("used").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_customer_free_gens_uidx").on(table.creatorId, table.customerId),
  ],
);

/** Reward-ladder credits that must stay on the creator shop that issued them. */
export const creatorCustomerEarned = pgTable(
  "creator_customer_earned",
  {
    creatorId: varchar("creator_id").notNull(),
    customerId: text("customer_id").notNull(),
    earnedCredits: integer("earned_credits").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_customer_earned_uidx").on(table.creatorId, table.customerId),
  ],
);

/**
 * AI lifestyle mockups ("See it worn", admin-only for now). One row per
 * Replicate google/nano-banana generation; doubles as the per-(design + gender)
 * cache, the re-roll/daily caps, and the per-call cost log.
 */
export const lifestyleMockups = pgTable(
  "lifestyle_mockups",
  {
    id: serial("id").primaryKey(),
    generationJobId: varchar("generation_job_id").notNull(),
    gender: text("gender").notNull(),
    garment: text("garment").notNull(),
    status: text("status").notNull(),
    imageUrl: text("image_url"),
    prompt: text("prompt"),
    setting: text("setting"),
    seed: text("seed"),
    predictionId: text("prediction_id"),
    predictTimeSec: decimal("predict_time_sec", { precision: 10, scale: 3 }),
    costUsd: decimal("cost_usd", { precision: 10, scale: 4 }),
    error: text("error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    completedAt: timestamp("completed_at"),
  },
  (table) => [
    index("lifestyle_mockups_job_gender_idx").on(table.generationJobId, table.gender, table.createdAt),
    index("lifestyle_mockups_created_idx").on(table.createdAt),
  ],
);
export type LifestyleMockupRow = typeof lifestyleMockups.$inferSelect;

export const creatorGenerationCosts = pgTable(
  "creator_generation_costs",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id").notNull(),
    generationJobId: varchar("generation_job_id").notNull(),
    sessionId: varchar("session_id"),
    customerId: text("customer_id"),
    customizerPageId: varchar("customizer_page_id"),
    costCents: integer("cost_cents").notNull(),
    billingMode: text("billing_mode"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_generation_costs_job_uidx").on(table.generationJobId),
    index("creator_generation_costs_creator_idx").on(table.creatorId, table.createdAt),
  ],
);

export const creatorDailyStats = pgTable(
  "creator_daily_stats",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id").notNull(),
    day: text("day").notNull(),
    visitors: integer("visitors").notNull().default(0),
    sessions: integer("sessions").notNull().default(0),
    pageViews: integer("page_views").notNull().default(0),
    generations: integer("generations").notNull().default(0),
    genCostCents: integer("gen_cost_cents").notNull().default(0),
    atcCount: integer("atc_count").notNull().default(0),
    orders: integer("orders").notNull().default(0),
    grossCents: integer("gross_cents").notNull().default(0),
    productProfitCents: integer("product_profit_cents").notNull().default(0),
    netContributionCents: integer("net_contribution_cents").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_daily_stats_uidx").on(table.creatorId, table.day),
  ],
);

export const creatorOrders = pgTable(
  "creator_orders",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    shopifyOrderId: text("shopify_order_id").notNull(),
    shopifyOrderName: text("shopify_order_name"),
    sessionId: varchar("session_id"),
    attributionSnapshot: jsonb("attribution_snapshot"),
    /** organic | ad. Organic until an ad referral is credited. */
    channel: text("channel").notNull().default("organic"),
    grossCents: integer("gross_cents").notNull().default(0),
    discountCents: integer("discount_cents").notNull().default(0),
    shippingCollectedCents: integer("shipping_collected_cents").notNull().default(0),
    fulfilmentCostCents: integer("fulfilment_cost_cents").notNull().default(0),
    transactionFeeCents: integer("transaction_fee_cents").notNull().default(0),
    productProfitCents: integer("product_profit_cents").notNull().default(0),
    aiGenCostCents: integer("ai_gen_cost_cents").notNull().default(0),
    netContributionCents: integer("net_contribution_cents").notNull().default(0),
    creatorShareCents: integer("creator_share_cents").notNull().default(0),
    aasShareCents: integer("aas_share_cents").notNull().default(0),
    refundCents: integer("refund_cents").notNull().default(0),
    /** Snapshot of the creator payout mode when the order was recorded. */
    payoutMode: text("payout_mode").notNull().default("revenue_share"),
    /** USD cents per eligible garment, snapshotted with the order. */
    flatPerItemCents: integer("flat_per_item_cents").notNull().default(500),
    /** Shirt/garment quantity. The generation-fee line is not included. */
    eligibleItemQty: integer("eligible_item_qty").notNull().default(0),
    refundedItemQty: integer("refunded_item_qty").notNull().default(0),
    status: text("status").notNull().default("paid"),
    payoutId: varchar("payout_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_orders_shopify_uidx").on(table.creatorId, table.shopifyOrderId),
    index("creator_orders_creator_idx").on(table.creatorId, table.createdAt),
  ],
);

export const creatorOrderLines = pgTable(
  "creator_order_lines",
  {
    id: serial("id").primaryKey(),
    creatorOrderId: varchar("creator_order_id").notNull(),
    shopifyLineId: text("shopify_line_id"),
    productTypeId: integer("product_type_id"),
    generationJobId: varchar("generation_job_id"),
    quantity: integer("quantity").notNull().default(1),
    /** False for the My Pet generation-fee line. */
    payoutEligible: boolean("payout_eligible").notNull().default(true),
    unitRevenueCents: integer("unit_revenue_cents").notNull().default(0),
    unitCogsCents: integer("unit_cogs_cents").notNull().default(0),
    /** Cart property _design_id, e.g. "My Pet — Pen Ink". */
    designTitle: text("design_title"),
    /** Cart property _mockup_url. May expire; the read path re-signs when it can. */
    mockupUrl: text("mockup_url"),
    /** Cart property _appai_my_pet_render_id. */
    myPetRenderId: text("my_pet_render_id"),
    /** Quantity refunded on this Shopify line. Order-level refunded_item_qty is the older total. */
    refundedQty: integer("refunded_qty").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("creator_order_lines_order_idx").on(table.creatorOrderId)],
);

export const creatorRankSnapshots = pgTable(
  "creator_rank_snapshots",
  {
    id: serial("id").primaryKey(),
    periodType: text("period_type").notNull(),
    periodKey: text("period_key").notNull(),
    metricKey: text("metric_key").notNull(),
    creatorId: varchar("creator_id").notNull(),
    valueCents: integer("value_cents"),
    value: decimal("value", { precision: 18, scale: 6 }),
    rank: integer("rank").notNull(),
    ofCount: integer("of_count").notNull(),
    percentile: decimal("percentile", { precision: 8, scale: 4 }),
    sharePct: decimal("share_pct", { precision: 8, scale: 4 }),
    computedAt: timestamp("computed_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_rank_snapshots_uidx").on(
      table.periodType,
      table.periodKey,
      table.metricKey,
      table.creatorId,
    ),
    index("creator_rank_snapshots_lookup_idx").on(
      table.periodType,
      table.periodKey,
      table.metricKey,
      table.rank,
    ),
  ],
);

export const creatorPayouts = pgTable(
  "creator_payouts",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    periodStart: timestamp("period_start"),
    periodEnd: timestamp("period_end"),
    amountCents: integer("amount_cents").notNull(),
    method: text("method"),
    status: text("status").notNull().default("pending"),
    adminNote: text("admin_note"),
    paidAt: timestamp("paid_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("creator_payouts_creator_idx").on(table.creatorId)],
);

/** Creator Marketplace Phase 8 — customer generation pack purchases (platform shop). */
export const creatorPackPurchases = pgTable(
  "creator_pack_purchases",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    customerId: text("customer_id").notNull(),
    sessionId: varchar("session_id"),
    shopifyOrderId: text("shopify_order_id").notNull(),
    shopifyLineId: text("shopify_line_id").notNull(),
    packId: text("pack_id").notNull(),
    credits: integer("credits").notNull(),
    priceCents: integer("price_cents").notNull().default(0),
    creditsClawed: integer("credits_clawed").notNull().default(0),
    status: text("status").notNull().default("paid"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_pack_purchases_line_uidx").on(
      table.shopifyOrderId,
      table.shopifyLineId,
    ),
    index("creator_pack_purchases_creator_idx").on(table.creatorId, table.createdAt),
    index("creator_pack_purchases_customer_idx").on(table.customerId),
  ],
);

/** Operator-curated style visibility per creator (globals and customs). */
export const creatorStyleAssignments = pgTable(
  "creator_style_assignments",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    creatorId: varchar("creator_id").notNull(),
    stylePresetId: integer("style_preset_id").notNull(),
    /** Creator on/off. */
    enabled: boolean("enabled").notNull().default(true),
    /** Operator offer. Retire/unassign sets false; do not delete the row. */
    available: boolean("available").notNull().default(true),
    /** Creator storefront style dropdown order (0 = first). */
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_style_assignments_uidx").on(table.creatorId, table.stylePresetId),
    index("creator_style_assignments_style_idx").on(table.stylePresetId),
  ],
);

export const creatorNotes = pgTable(
  "creator_notes",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id"),
    applicationId: varchar("application_id"),
    author: text("author"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("creator_notes_creator_idx").on(table.creatorId),
    index("creator_notes_application_idx").on(table.applicationId),
  ],
);

export const creatorEmailLog = pgTable(
  "creator_email_log",
  {
    id: serial("id").primaryKey(),
    creatorId: varchar("creator_id"),
    applicationId: varchar("application_id"),
    templateKey: text("template_key").notNull(),
    recipient: text("recipient").notNull(),
    status: text("status").notNull().default("skipped"),
    error: text("error"),
    sentAt: timestamp("sent_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("creator_email_log_creator_idx").on(table.creatorId)],
);

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: serial("id").primaryKey(),
    source: text("source").notNull(),
    category: text("category").notNull(),
    status: text("status").notNull().default("open"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    reporterEmail: text("reporter_email").notNull(),
    reporterName: text("reporter_name"),
    creatorId: varchar("creator_id"),
    merchantId: varchar("merchant_id"),
    shopDomain: text("shop_domain"),
    pageUrl: text("page_url"),
    userAgent: text("user_agent"),
    generationJobId: varchar("generation_job_id"),
    generationSnapshot: jsonb("generation_snapshot"),
    attachmentUrls: jsonb("attachment_urls").$type<string[]>(),
    lastReplyRole: text("last_reply_role"),
    lastReplyAt: timestamp("last_reply_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at"),
  },
  (table) => [
    index("support_tickets_source_idx").on(table.source, table.status),
    index("support_tickets_creator_idx").on(table.creatorId),
    index("support_tickets_merchant_idx").on(table.merchantId),
    index("support_tickets_shop_idx").on(table.shopDomain),
    index("support_tickets_updated_idx").on(table.updatedAt),
  ],
);

export type SupportTicketRow = typeof supportTickets.$inferSelect;
export type InsertSupportTicketRow = typeof supportTickets.$inferInsert;

export const supportTicketReplies = pgTable(
  "support_ticket_replies",
  {
    id: serial("id").primaryKey(),
    ticketId: integer("ticket_id").notNull(),
    authorRole: text("author_role").notNull(),
    authorName: text("author_name"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("support_ticket_replies_ticket_idx").on(table.ticketId, table.createdAt)],
);

export type SupportTicketReplyRow = typeof supportTicketReplies.$inferSelect;

export const helpArticles = pgTable(
  "help_articles",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    summary: text("summary"),
    body: text("body").notNull(),
    demoUrl: text("demo_url"),
    audience: text("audience").notNull().default("both"),
    category: text("category").notNull().default("other"),
    published: boolean("published").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("help_articles_slug_uidx").on(table.slug),
    index("help_articles_audience_idx").on(table.audience, table.published),
  ],
);

export type HelpArticleRow = typeof helpArticles.$inferSelect;
export type InsertHelpArticleRow = typeof helpArticles.$inferInsert;

/** Studio Art Class newsletter — platform-owned list (not merchant quota). */
export const studioNewsletterSubscribers = pgTable(
  "studio_newsletter_subscribers",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    email: text("email").notNull(),
    /** merchant | creator | store_user */
    source: text("source").notNull(),
    shopDomain: text("shop_domain"),
    creatorUsername: text("creator_username"),
    customerId: varchar("customer_id"),
    creditGranted: boolean("credit_granted").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("studio_newsletter_email_uidx").on(table.email),
    index("studio_newsletter_source_idx").on(table.source, table.createdAt),
  ],
);

export type StudioNewsletterSubscriber = typeof studioNewsletterSubscribers.$inferSelect;

/** Per-shop Shopify variant ids for merchant-sold Studio Credit packs. */
export const merchantPackVariants = pgTable(
  "merchant_pack_variants",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    shopDomain: text("shop_domain").notNull(),
    packId: text("pack_id").notNull(),
    variantId: text("variant_id").notNull(),
    productId: text("product_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("merchant_pack_variants_shop_pack_uidx").on(table.shopDomain, table.packId),
    index("merchant_pack_variants_shop_idx").on(table.shopDomain),
  ],
);

export type MerchantPackVariant = typeof merchantPackVariants.$inferSelect;

/** Merchant shop generation-pack purchases (customer pays store; wholesale to merchant). */
export const merchantPackPurchases = pgTable(
  "merchant_pack_purchases",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    shopDomain: text("shop_domain").notNull(),
    customerId: text("customer_id").notNull(),
    shopifyOrderId: text("shopify_order_id").notNull(),
    shopifyLineId: text("shopify_line_id").notNull(),
    packId: text("pack_id").notNull(),
    credits: integer("credits").notNull(),
    priceCents: integer("price_cents").notNull().default(0),
    wholesaleCents: integer("wholesale_cents").notNull().default(0),
    creditsClawed: integer("credits_clawed").notNull().default(0),
    status: text("status").notNull().default("paid"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("merchant_pack_purchases_line_uidx").on(
      table.shopifyOrderId,
      table.shopifyLineId,
    ),
    index("merchant_pack_purchases_shop_idx").on(table.shopDomain, table.createdAt),
    index("merchant_pack_purchases_customer_idx").on(table.customerId),
  ],
);

export type MerchantPackPurchase = typeof merchantPackPurchases.$inferSelect;

/** Creator shops a signed-in customer has opened (gallery “shops you've used”). */
export const creatorCustomerShopVisits = pgTable(
  "creator_customer_shop_visits",
  {
    id: serial("id").primaryKey(),
    customerId: varchar("customer_id").notNull(),
    creatorId: varchar("creator_id").notNull(),
    creatorUsername: text("creator_username").notNull(),
    shopName: text("shop_name"),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("creator_customer_shop_visits_uidx").on(table.customerId, table.creatorId),
    index("creator_customer_shop_visits_customer_idx").on(table.customerId, table.lastSeenAt),
  ],
);

export type CreatorCustomerShopVisit = typeof creatorCustomerShopVisits.$inferSelect;

// ── Shipping Coverage Service (Printify table ingestion + geo-gating) ─────────
// See docs/Shipping-rates-plan/shipping-rates-and-geo-gating-spec.md.
// All money columns are USD cents (Printify v2 ceiling table). Standard tier only.

/** One (blueprint, print provider) pair = one shipping class. */
export const shippingClasses = pgTable(
  "shipping_classes",
  {
    id: serial("id").primaryKey(),
    blueprintId: integer("blueprint_id").notNull(),
    providerId: integer("provider_id").notNull(),
    name: text("name").notNull().default(""),
    /** Printify shipping method actually ingested (e.g. "standard"). */
    shippingMethod: text("shipping_method").notNull().default("standard"),
    tableHash: text("table_hash"),
    /**
     * Cross-zone variant groups (JSON): [{ group: "g1", label: "11\" x 14\"…",
     * printifyVariantIds: [..] }] sorted cheapest-first by US first-item rate.
     * Two variants share a group iff their (first, additional) pair matches in
     * EVERY zone of the table.
     */
    variantGroupsJson: text("variant_groups_json").notNull().default("[]"),
    /** Manual per-class overrides for tier evaluation (null = platform defaults). */
    absoluteCapCentsOverride: integer("absolute_cap_cents_override"),
    typicalRetailCentsOverride: integer("typical_retail_cents_override"),
    /**
     * Per-class override of BandConfig.groupDeltaSplitThresholdCents (null =
     * default 200). Interim merge lever for profile-budget pressure: raising it
     * merges a class's per-group profiles into shared ones (cheaper on the
     * 99-profile cap, worse tolerance). 493:36 (Framed Vertical, Choice) stays
     * 6-way split by default — monitor mixed-size framed cart frequency
     * post-launch before touching this.
     */
    groupDeltaSplitThresholdCents: integer("group_delta_split_threshold_cents"),
    lastFetchedAt: timestamp("last_fetched_at"),
    lastChangedAt: timestamp("last_changed_at"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_classes_bp_provider_uidx").on(table.blueprintId, table.providerId),
  ],
);

export type ShippingClass = typeof shippingClasses.$inferSelect;

/** Normalised per-zone per-variant-group rate with exclusion-tier verdict. */
export const shippingRates = pgTable(
  "shipping_rates",
  {
    id: serial("id").primaryKey(),
    shippingClassId: integer("shipping_class_id").notNull(),
    /** ISO 3166-1 alpha-2, or "ROW" for rest-of-world. */
    countryCode: text("country_code").notNull(),
    /** Cross-zone variant group key ("g1"…), never null — single-group classes use "g1". */
    variantGroup: text("variant_group").notNull(),
    firstItemCents: integer("first_item_cents").notNull(),
    additionalCents: integer("additional_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    shippable: boolean("shippable").notNull().default(true),
    /** normal | warned | excluded (spec 0.4 tiers). */
    tier: text("tier").notNull().default("normal"),
    /** Diagnostics: firstItem / typicalRetail in basis points; null when retail unknown. */
    ratioBp: integer("ratio_bp"),
    /** Typical retail used for the ratio (median group retail or COGS fallback). */
    typicalRetailCents: integer("typical_retail_cents"),
    /** Why this tier: threshold | absolute_cap | manual_block | manual_allow | no_retail. */
    tierReason: text("tier_reason"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_rates_class_country_group_uidx").on(
      table.shippingClassId,
      table.countryCode,
      table.variantGroup,
    ),
    index("shipping_rates_class_idx").on(table.shippingClassId),
  ],
);

export type ShippingRate = typeof shippingRates.$inferSelect;

/** Our catalogue variant → shipping class/group mapping (+ Phase 2 pseudo-weight). */
export const variantShipping = pgTable(
  "variant_shipping",
  {
    id: serial("id").primaryKey(),
    shippingClassId: integer("shipping_class_id").notNull(),
    productTypeId: integer("product_type_id").notNull(),
    /** variantMap key on the product type, e.g. "sizeId:colorId". */
    sizeColorKey: text("size_color_key").notNull(),
    printifyVariantId: text("printify_variant_id").notNull(),
    shopifyVariantId: text("shopify_variant_id"),
    variantGroup: text("variant_group").notNull(),
    /** Phase 2: additionalCents in the reference zone (1 gram = 1 cent). */
    pseudoWeightGrams: integer("pseudo_weight_grams"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("variant_shipping_product_variant_uidx").on(
      table.productTypeId,
      table.printifyVariantId,
    ),
    index("variant_shipping_class_idx").on(table.shippingClassId),
  ],
);

export type VariantShipping = typeof variantShipping.$inferSelect;

/** Raw Printify table snapshots (one per hash change) for audit/replay. */
export const shippingTableSnapshots = pgTable(
  "shipping_table_snapshots",
  {
    id: serial("id").primaryKey(),
    shippingClassId: integer("shipping_class_id").notNull(),
    tableHash: text("table_hash").notNull(),
    rawJson: text("raw_json").notNull(),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [index("shipping_table_snapshots_class_idx").on(table.shippingClassId, table.fetchedAt)],
);

export type ShippingTableSnapshot = typeof shippingTableSnapshots.$inferSelect;

/** Audit log: every rate/zone/group/tier change from a sync (spec 0.1). */
export const shippingRateAudit = pgTable(
  "shipping_rate_audit",
  {
    id: serial("id").primaryKey(),
    shippingClassId: integer("shipping_class_id").notNull(),
    syncRunId: integer("sync_run_id"),
    countryCode: text("country_code"),
    variantGroup: text("variant_group"),
    /** class_added | rate_changed | zone_added | zone_removed | grouping_changed | tier_changed */
    changeType: text("change_type").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("shipping_rate_audit_class_idx").on(table.shippingClassId, table.createdAt)],
);

export type ShippingRateAudit = typeof shippingRateAudit.$inferSelect;

/** Manual per-class (or global, shippingClassId=0) country block/allow overrides. */
export const shippingZoneRules = pgTable(
  "shipping_zone_rules",
  {
    id: serial("id").primaryKey(),
    /** 0 = applies to every class. */
    shippingClassId: integer("shipping_class_id").notNull().default(0),
    countryCode: text("country_code").notNull(),
    /** block | allow — overrides tier thresholds in both directions. */
    action: text("action").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_zone_rules_class_country_uidx").on(table.shippingClassId, table.countryCode),
  ],
);

export type ShippingZoneRule = typeof shippingZoneRules.$inferSelect;

/** Materialised coverage matrix: (product, country) → shippable/tier/from-price. */
export const shippingCoverage = pgTable(
  "shipping_coverage",
  {
    id: serial("id").primaryKey(),
    productTypeId: integer("product_type_id").notNull(),
    countryCode: text("country_code").notNull(),
    shippable: boolean("shippable").notNull(),
    /** normal | warned | excluded — best (least severe) tier among the product's shippable groups. */
    tier: text("tier").notNull(),
    /** "from $X" price: min first-item cents among the product's shippable groups. */
    firstItemCents: integer("first_item_cents"),
    additionalCents: integer("additional_cents"),
    shippingClassId: integer("shipping_class_id").notNull(),
    tableHash: text("table_hash"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_coverage_product_country_uidx").on(table.productTypeId, table.countryCode),
    index("shipping_coverage_country_idx").on(table.countryCode, table.shippable),
  ],
);

export type ShippingCoverage = typeof shippingCoverage.$inferSelect;

/**
 * One shipping-tables sync run (nightly | boot | manual | seed).
 * started_at and finished_at are `timestamp without time zone`. The skip guard
 * does not read them; it compares platform_config ISO strings with Date.now().
 * A reader in a non-UTC zone will treat these naive values as local time.
 */
export const shippingSyncRuns = pgTable("shipping_sync_runs", {
  id: serial("id").primaryKey(),
  source: text("source").notNull().default("manual"),
  status: text("status").notNull().default("running"), // running | complete | failed
  classesChecked: integer("classes_checked").notNull().default(0),
  classesChanged: integer("classes_changed").notNull().default(0),
  classesFailed: integer("classes_failed").notNull().default(0),
  summaryJson: text("summary_json").notNull().default("{}"),
  error: text("error"),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
});

export type ShippingSyncRun = typeof shippingSyncRuns.$inferSelect;

// ── Phase 3: Shopify delivery-profile reconciler (per-shop) ──────────────────

/** Per-shop shipping sync mode + reconcile bookkeeping. */
export const shippingStoreSettings = pgTable(
  "shipping_store_settings",
  {
    id: serial("id").primaryKey(),
    shopDomain: text("shop_domain").notNull(),
    /**
     * off   → reconciler never applies (dry-run allowed); checkout unchanged.
     * table → weight-banded delivery profiles managed by the reconciler.
     * exact → CarrierService quotes (Exact Mode, later). Mutually exclusive
     *         with table: table mode must not attach the carrier.
     */
    shippingMode: text("shipping_mode").notNull().default("off"),
    /** When ON, reconciler writes pseudo-weights to app-created variants. */
    manageVariantWeights: boolean("manage_variant_weights").notNull().default(true),
    /** Per-shop re-validated rates-per-zone cap (scratch-profile probe on first apply). */
    probedMaxRatesPerZone: integer("probed_max_rates_per_zone"),
    probedAt: timestamp("probed_at"),
    /**
     * Pinned buffered USD→shop-unit FX rate (string decimal; "1" for USD).
     * Pinned so daily FX noise does not rewrite every rate; re-pinned only
     * when drift exceeds SHIPPING_FX_REPIN_DRIFT (default 7.5%).
     */
    pinnedFxRate: text("pinned_fx_rate"),
    /** ISO-4217 the pin converts into (USD→this). Needed so rewards display can reuse the shop pin. */
    pinnedFxCurrency: text("pinned_fx_currency"),
    pinnedFxAt: timestamp("pinned_fx_at"),
    lastReconcileAt: timestamp("last_reconcile_at"),
    /** ok | error | partial */
    lastReconcileStatus: text("last_reconcile_status"),
    lastReconcileError: text("last_reconcile_error"),
    lastReconcileSummaryJson: text("last_reconcile_summary_json").notNull().default("{}"),
    /**
     * $0 "Free Shipping" above an order subtotal, for the listed countries only.
     * Off (the default) leaves desired state identical to the weight bands.
     * Threshold is shop-currency minor units (7500 = 75.00). Countries are
     * comma-separated ISO codes. The theme free-shipping bar is a separate
     * theme setting and is not read from this row.
     */
    freeShippingEnabled: boolean("free_shipping_enabled").notNull().default(false),
    freeShippingThresholdCents: integer("free_shipping_threshold_cents").notNull().default(7500),
    /** Shop-currency minor units for the paid flat rate when the offer is on. */
    freeShippingFlatCents: integer("free_shipping_flat_cents").notNull().default(495),
    freeShippingCountries: text("free_shipping_countries").notNull().default("US"),
    /** orders/paid submits this shop to Printify only when this is true AND FLAT_ORDER_FULFILLMENT_ENABLED=true. */
    flatOrderFulfillmentEnabled: boolean("flat_order_fulfillment_enabled").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("shipping_store_settings_shop_uidx").on(table.shopDomain)],
);

export type ShippingStoreSettings = typeof shippingStoreSettings.$inferSelect;

/** ID map: one app-owned Shopify delivery profile per (shop, profileKey). */
export const shippingStoreProfiles = pgTable(
  "shipping_store_profiles",
  {
    id: serial("id").primaryKey(),
    shopDomain: text("shop_domain").notNull(),
    /** Phase 2 profile key, e.g. "540:99#g4" or "6:99#all". */
    profileKey: text("profile_key").notNull(),
    shippingClassId: integer("shipping_class_id").notNull(),
    /** null = shared "#all" profile. */
    variantGroup: text("variant_group"),
    shopifyProfileId: text("shopify_profile_id"),
    shopifyLocationGroupId: text("shopify_location_group_id"),
    /** Hash of the desired zones+rates+name; matching hash → zones/rates are a no-op. */
    desiredHash: text("desired_hash"),
    /** pending | synced | error */
    status: text("status").notNull().default("pending"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_store_profiles_shop_key_uidx").on(table.shopDomain, table.profileKey),
    index("shipping_store_profiles_shop_idx").on(table.shopDomain),
  ],
);

export type ShippingStoreProfile = typeof shippingStoreProfiles.$inferSelect;

/** ID map: zones inside an app-owned profile (collapsed country groups / ROW). */
export const shippingStoreZones = pgTable(
  "shipping_store_zones",
  {
    id: serial("id").primaryKey(),
    storeProfileId: integer("store_profile_id").notNull(),
    /** Stable key: "ROW", "BLOCKED", or sha1 of the sorted country list. */
    zoneKey: text("zone_key").notNull(),
    shopifyZoneId: text("shopify_zone_id"),
    countriesJson: text("countries_json").notNull().default("[]"),
    restOfWorld: boolean("rest_of_world").notNull().default(false),
    /** Hash of the zone's rate list — skip method-definition writes when equal. */
    desiredHash: text("desired_hash"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_store_zones_profile_key_uidx").on(table.storeProfileId, table.zoneKey),
  ],
);

export type ShippingStoreZone = typeof shippingStoreZones.$inferSelect;

/** ID map: weight-band method definitions inside a zone. */
export const shippingStoreRates = pgTable(
  "shipping_store_rates",
  {
    id: serial("id").primaryKey(),
    storeZoneId: integer("store_zone_id").notNull(),
    /** 0-based band index; the final open band is the highest index. */
    bandIndex: integer("band_index").notNull(),
    shopifyMethodDefinitionId: text("shopify_method_definition_id"),
    lowerGrams: integer("lower_grams").notNull(),
    /** null = unbounded open band. */
    upperGrams: integer("upper_grams"),
    /** Price in the SHOP's currency minor units (post-FX). */
    priceCents: integer("price_cents").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_store_rates_zone_band_uidx").on(table.storeZoneId, table.bandIndex),
  ],
);

export type ShippingStoreRate = typeof shippingStoreRates.$inferSelect;

/**
 * Variants the reconciler has associated into an app profile (base + shadow).
 * Needed for GC / kill-switch dissociation and idempotent weight writes.
 */
export const shippingStoreVariants = pgTable(
  "shipping_store_variants",
  {
    id: serial("id").primaryKey(),
    shopDomain: text("shop_domain").notNull(),
    storeProfileId: integer("store_profile_id").notNull(),
    /** Numeric Shopify variant id (no gid prefix). */
    shopifyVariantId: text("shopify_variant_id").notNull(),
    /** base | shadow */
    source: text("source").notNull().default("base"),
    pseudoWeightGrams: integer("pseudo_weight_grams"),
    weightWrittenAt: timestamp("weight_written_at"),
    associatedAt: timestamp("associated_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("shipping_store_variants_shop_variant_uidx").on(
      table.shopDomain,
      table.shopifyVariantId,
    ),
    index("shipping_store_variants_profile_idx").on(table.storeProfileId),
  ],
);

export type ShippingStoreVariant = typeof shippingStoreVariants.$inferSelect;
