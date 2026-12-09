// Store subscriptions (Apple App Store / Google Play) — native apps only.
//
// Three plans: Free, Standard and Premium. Free needs no purchase; Standard and
// Premium are auto-renewing monthly subscriptions in one store subscription
// group, so moving between them is an upgrade/downgrade, not a second purchase.
// Billing talks directly to StoreKit / Play Billing via @capgo/native-purchases —
// no third-party billing service, and purchase data is never sent to the relay.
//
// The web build can't take payments, so it always runs as Free.
//
// Pricing lives in the store consoles, not here: the app always shows the
// localized price the store returns. See docs/store-compliance.md.

import { Capacitor } from "@capacitor/core";
import { NativePurchases, PURCHASE_TYPE, type Product, type Transaction } from "@capgo/native-purchases";

export type Tier = "free" | "standard" | "premium";
export type PaidTier = Exclude<Tier, "free">;

/** Product IDs — must be identical in App Store Connect and Play Console. */
export const PRODUCT_IDS: Record<PaidTier, string> = {
  standard: "phantom_standard_monthly",
  premium: "phantom_premium_monthly",
};
/** Google Play base plan ID used by both subscriptions (auto-renewing, monthly, no free trial). */
export const ANDROID_BASE_PLAN_ID = "monthly";

const TIER_RANK: Record<Tier, number> = { free: 0, standard: 1, premium: 2 };

/** Lowest plan that unlocks each gated feature. Delete-after-read is on every plan. */
export const FEATURE_TIER = {
  groupChats: "standard",
  notepad: "standard",
  voiceMessages: "standard",
  calls: "premium",
  voiceFilter: "premium",
  scrambledMessages: "premium",
  appDisguise: "premium",
  panicPin: "premium",
  notepadDecoy: "premium",
  pinDrops: "premium",
  vanishingGroups: "premium",
} as const satisfies Record<string, Tier>;
export type Feature = keyof typeof FEATURE_TIER;

export const hasFeature = (tier: Tier, feature: Feature): boolean =>
  TIER_RANK[tier] >= TIER_RANK[FEATURE_TIER[feature]];

export const storeBillingAvailable = (): boolean => Capacitor.isNativePlatform();

function isActivePurchase(p: Partial<Transaction>, platform: string, now: number): boolean {
  if (p.revocationDate) return false;
  if (platform === "android") return p.purchaseState === "1";
  if (p.isActive === true) return true;
  return !!p.expirationDate && Date.parse(p.expirationDate) > now;
}

/**
 * Pure entitlement check, kept separate from the plugin so it can be tested.
 * Returns the highest plan with an active purchase.
 * - iOS: StoreKit reports isActive / expirationDate per subscription.
 * - Android: Play only returns current subscriptions; purchaseState "1" = purchased.
 */
export function tierFromPurchases(
  purchases: readonly Partial<Transaction>[],
  platform: string,
  now: number = Date.now()
): Tier {
  let tier: Tier = "free";
  for (const p of purchases) {
    if (!isActivePurchase(p, platform, now)) continue;
    if (p.productIdentifier === PRODUCT_IDS.premium) return "premium";
    if (p.productIdentifier === PRODUCT_IDS.standard) tier = "standard";
  }
  return tier;
}

/** Longest a store lookup may hold the queue before the next one is let through. */
const QUEUE_GUARD_MS = 30_000;
let storeQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs store lookups one at a time. On Android the billing plugin ends the previous Play
 * connection whenever a new call starts, even while that connection is still waiting for Play's
 * answer, so two overlapping lookups (both plans at once, or the plan check at start-up) cut each
 * other off and come back empty or never return. A lookup that never settles releases the queue
 * after QUEUE_GUARD_MS so one stuck call can't block every later one. Purchases aren't queued:
 * the plugin protects a connection with an open purchase flow.
 */
export function serialStoreCall<T>(work: () => Promise<T>): Promise<T> {
  const run = storeQueue.then(work, work);
  const guard = new Promise((resolve) => setTimeout(resolve, QUEUE_GUARD_MS));
  storeQueue = Promise.race([run, guard]).catch(() => undefined);
  return run;
}

export async function getActiveTier(): Promise<Tier> {
  if (!storeBillingAvailable()) return "free";
  const { purchases } = await serialStoreCall(() =>
    NativePurchases.getPurchases({
      productType: PURCHASE_TYPE.SUBS,
      onlyCurrentEntitlements: true,
    })
  );
  return tierFromPurchases(purchases, Capacitor.getPlatform());
}

/**
 * Turn a store error into something a user (or a tester reading the screen) can act on.
 * Play Billing reports a subscription it can't return as "Product not found", which is a
 * store-setup or install problem, not a connection problem.
 */
export function storeErrorMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  if (/product not found|no subscription offers|no pricing phases/i.test(detail))
    return `This subscription isn't available from the store yet. (${detail})`;
  if (/BILLING_UNAVAILABLE|FEATURE_NOT_SUPPORTED/i.test(detail))
    return `Store billing isn't available on this device or account. Sign in to the store app and try again. (${detail})`;
  if (/SERVICE_UNAVAILABLE|SERVICE_DISCONNECTED|NETWORK|timed? ?out/i.test(detail))
    return "Couldn't reach the store. Check your connection and try again.";
  return detail ? `The store returned an error: ${detail}` : "Couldn't reach the store. Check your connection and try again.";
}

/**
 * The store answered but returned none of the subscriptions. That isn't a
 * connection problem: StoreKit / Play Billing reached the store and the products
 * aren't available to this build (on Apple: Paid Apps Agreement not active, a
 * subscription missing metadata or not yet approved, or not attached to the app
 * version). Naming the IDs lets a tester see which listing to check.
 */
export function missingProductsMessage(platform: string, missing: readonly PaidTier[]): string {
  const store = platform === "ios" ? "The App Store" : "Google Play";
  const ids = missing.map((tier) => PRODUCT_IDS[tier]).join(", ");
  return `${store} didn't return the subscription${missing.length === 1 ? "" : "s"} for this version of the app, so they can't be bought yet. Try again later. (${ids})`;
}

/** How long to wait for the store before telling the user it couldn't be reached. */
export const STORE_TIMEOUT_MS = 20_000;

/** Rejects with a "timed out" error (see storeErrorMessage) if the store doesn't answer in time. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The store timed out after ${Math.round(ms / 1000)} seconds`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Match the store's answer to the two plans.
 * - Android: Play returns one entry per base plan, with the product ID in `planIdentifier` and
 *   the base plan ID in `identifier`; prefer our base plan, else any active one.
 * - iOS: `identifier` is the product ID.
 */
export function matchPlanProducts(platform: string, products: readonly Product[]): Record<PaidTier, Product | null> {
  const pick = (tier: PaidTier): Product | null => {
    const productId = PRODUCT_IDS[tier];
    if (platform === "android") {
      const offers = products.filter((p) => p.planIdentifier === productId);
      return offers.find((p) => p.identifier === ANDROID_BASE_PLAN_ID) ?? offers[0] ?? null;
    }
    return products.find((p) => p.identifier === productId) ?? null;
  };
  return { standard: pick("standard"), premium: pick("premium") };
}

/**
 * What the plan picker shows after asking the store for both plans. A plan the store returned
 * stays buyable even if the other is missing. The message names the missing product IDs, or the
 * store error when the store couldn't be used at all.
 */
export function planLoadOutcome(
  platform: string,
  result: PromiseSettledResult<readonly Product[]>
): { products: Record<PaidTier, Product | null>; message: string | null } {
  const none: Record<PaidTier, Product | null> = { standard: null, premium: null };
  if (result.status === "rejected") {
    const detail = String(result.reason instanceof Error ? result.reason.message : result.reason);
    // The plugin reports "Product not found" when Play returned none of the requested products.
    if (/product not found/i.test(detail)) return { products: none, message: missingProductsMessage(platform, ["standard", "premium"]) };
    return { products: none, message: storeErrorMessage(result.reason) };
  }
  const products = matchPlanProducts(platform, result.value);
  const missing = (["standard", "premium"] as const).filter((tier) => !products[tier]);
  return { products, message: missing.length ? missingProductsMessage(platform, missing) : null };
}

/** Fetch both paid plans from the store in one request. */
export async function getPlanProducts(): Promise<readonly Product[]> {
  const { products } = await serialStoreCall(() =>
    NativePurchases.getProducts({
      productIdentifiers: [PRODUCT_IDS.standard, PRODUCT_IDS.premium],
      productType: PURCHASE_TYPE.SUBS,
    })
  );
  return products;
}

/** Buy (or switch to) a plan. Resolves to the plan now active. */
export async function purchasePlan(tier: PaidTier): Promise<Tier> {
  await NativePurchases.purchaseProduct({
    productIdentifier: PRODUCT_IDS[tier],
    planIdentifier: ANDROID_BASE_PLAN_ID,
    productType: PURCHASE_TYPE.SUBS,
    quantity: 1,
  });
  return getActiveTier();
}

export async function restorePurchases(): Promise<Tier> {
  await serialStoreCall(() => NativePurchases.restorePurchases());
  return getActiveTier();
}

export const manageSubscription = () => NativePurchases.manageSubscriptions();

/** iOS only: Apple's offer-code sheet (used for the owners' free codes). */
export const canRedeemOfferCode = () => Capacitor.getPlatform() === "ios";
export const redeemOfferCode = () => NativePurchases.presentOfferCodeRedeemSheet();

export function onSubscriptionChange(cb: () => void): () => void {
  if (!storeBillingAvailable()) return () => {};
  const handle = NativePurchases.addListener("transactionUpdated", cb);
  return () => {
    void handle.then((h) => h.remove());
  };
}
