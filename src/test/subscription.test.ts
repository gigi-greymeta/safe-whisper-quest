import { describe, it, expect, vi } from "vitest";

vi.mock("@capgo/native-purchases", () => ({ NativePurchases: {}, PURCHASE_TYPE: { SUBS: "subs" } }));

import { hasFeature, tierFromPurchases, storeErrorMessage, missingProductsMessage, planLoadOutcome, serialStoreCall, withTimeout, PRODUCT_IDS } from "@/lib/subscription";

const now = Date.parse("2026-11-21T00:00:00Z");
const future = "2026-12-21T00:00:00Z";
const past = "2026-11-01T00:00:00Z";
const standard = PRODUCT_IDS.standard;
const premium = PRODUCT_IDS.premium;

describe("tierFromPurchases", () => {
  it("iOS: active or unexpired subscription unlocks its plan", () => {
    expect(tierFromPurchases([{ productIdentifier: premium, isActive: true }], "ios", now)).toBe("premium");
    expect(tierFromPurchases([{ productIdentifier: standard, expirationDate: future }], "ios", now)).toBe("standard");
  });

  it("iOS: expired, refunded or other products leave the user on Free", () => {
    expect(tierFromPurchases([{ productIdentifier: premium, isActive: false, expirationDate: past }], "ios", now)).toBe("free");
    expect(tierFromPurchases([{ productIdentifier: premium, isActive: true, revocationDate: past }], "ios", now)).toBe("free");
    expect(tierFromPurchases([{ productIdentifier: "something_else", isActive: true }], "ios", now)).toBe("free");
    expect(tierFromPurchases([], "ios", now)).toBe("free");
  });

  it("Android: only purchased state unlocks", () => {
    expect(tierFromPurchases([{ productIdentifier: standard, purchaseState: "1" }], "android", now)).toBe("standard");
    expect(tierFromPurchases([{ productIdentifier: premium, purchaseState: "2" }], "android", now)).toBe("free");
  });

  it("picks the highest active plan when both are present", () => {
    const both = [
      { productIdentifier: standard, purchaseState: "1" },
      { productIdentifier: premium, purchaseState: "1" },
    ];
    expect(tierFromPurchases(both, "android", now)).toBe("premium");
  });
});

describe("hasFeature", () => {
  it("Free has no group chats or Premium features", () => {
    expect(hasFeature("free", "groupChats")).toBe(false);
    expect(hasFeature("free", "panicPin")).toBe(false);
  });
  it("Standard adds group chats and the basic notepad", () => {
    expect(hasFeature("standard", "groupChats")).toBe(true);
    expect(hasFeature("standard", "notepad")).toBe(true);
    expect(hasFeature("free", "notepad")).toBe(false);
    expect(hasFeature("standard", "voiceMessages")).toBe(true);
    expect(hasFeature("free", "voiceMessages")).toBe(false);
    for (const f of ["calls", "voiceFilter", "scrambledMessages", "appDisguise", "panicPin", "notepadDecoy", "pinDrops", "vanishingGroups"] as const)
      expect(hasFeature("standard", f)).toBe(false);
  });
  it("Premium has everything", () => {
    for (const f of ["groupChats", "notepad", "calls", "voiceFilter", "scrambledMessages", "appDisguise", "panicPin", "notepadDecoy", "pinDrops", "vanishingGroups", "voiceMessages"] as const)
      expect(hasFeature("premium", f)).toBe(true);
  });
});

describe("storeErrorMessage", () => {
  it("explains a product Play can't return instead of blaming the connection", () => {
    expect(storeErrorMessage(new Error("Product not found"))).toMatch(/isn't available from the store yet.*Product not found/);
  });
  it("flags billing unavailable on the device or account", () => {
    expect(storeErrorMessage(new Error("Billing error: BILLING_UNAVAILABLE"))).toMatch(/Sign in to the store app/);
  });
  it("keeps the connection message for real network failures", () => {
    expect(storeErrorMessage(new Error("SERVICE_UNAVAILABLE"))).toMatch(/Check your connection/);
  });
  it("shows unknown errors verbatim", () => {
    expect(storeErrorMessage(new Error("DEVELOPER_ERROR"))).toBe("The store returned an error: DEVELOPER_ERROR");
  });
});

describe("missingProductsMessage", () => {
  it("says the store returned no subscriptions, not that the connection failed", () => {
    const text = missingProductsMessage("ios", ["standard", "premium"]);
    expect(text).toMatch(/^The App Store didn't return the subscriptions/);
    expect(text).not.toMatch(/connection/i);
    expect(text).toContain("phantom_standard_monthly, phantom_premium_monthly");
  });
  it("names Google Play on Android and a single missing product", () => {
    expect(missingProductsMessage("android", ["premium"])).toMatch(/^Google Play didn't return the subscription for.*\(phantom_premium_monthly\)$/);
  });
});

describe("planLoadOutcome", () => {
  // As the Android plugin reports them: one entry per base plan, product ID in planIdentifier.
  const android = (productId: string, basePlan = "monthly") => ({ identifier: basePlan, planIdentifier: productId, priceString: "$3.99" }) as never;
  const ok = (value: unknown[]) => ({ status: "fulfilled", value }) as PromiseFulfilledResult<never>;
  const failed = (message: string) => ({ status: "rejected", reason: new Error(message) }) as PromiseRejectedResult;

  it("matches both Android plans from one answer", () => {
    const outcome = planLoadOutcome("android", ok([android(standard), android(premium)]));
    expect(outcome.message).toBeNull();
    expect(outcome.products.standard).toMatchObject({ planIdentifier: standard });
    expect(outcome.products.premium).toMatchObject({ planIdentifier: premium });
  });
  it("uses another active base plan when ours isn't there", () => {
    const outcome = planLoadOutcome("android", ok([android(standard, "monthly-au"), android(premium)]));
    expect(outcome.products.standard).toMatchObject({ identifier: "monthly-au" });
  });
  it("matches iOS plans by product ID", () => {
    const outcome = planLoadOutcome("ios", ok([{ identifier: premium } as never]));
    expect(outcome.products).toEqual({ standard: null, premium: { identifier: premium } });
    expect(outcome.message).toMatch(/^The App Store .*\(phantom_standard_monthly\)$/);
  });
  it("keeps the plan Play returned and names the missing one", () => {
    const outcome = planLoadOutcome("android", ok([android(premium)]));
    expect(outcome.products.standard).toBeNull();
    expect(outcome.message).toMatch(/\(phantom_standard_monthly\)$/);
  });
  it("names both products when Play returns neither", () => {
    expect(planLoadOutcome("android", failed("Product not found")).message).toMatch(/phantom_standard_monthly, phantom_premium_monthly/);
  });
  it("reports a store failure, not missing products, when billing itself is unavailable", () => {
    expect(planLoadOutcome("android", failed("BILLING_UNAVAILABLE")).message).toMatch(/^Store billing isn't available/);
  });
});

describe("serialStoreCall", () => {
  it("never lets two store lookups overlap", async () => {
    let running = 0, overlapped = false;
    const lookup = () => serialStoreCall(async () => {
      running++;
      if (running > 1) overlapped = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
    });
    await Promise.all([lookup(), lookup(), lookup()]);
    expect(overlapped).toBe(false);
  });
  it("still runs the next lookup after one fails", async () => {
    await expect(serialStoreCall(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(serialStoreCall(() => Promise.resolve("next"))).resolves.toBe("next");
  });
});

describe("withTimeout", () => {
  it("passes through a store answer that arrives in time", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
  });
  it("gives up on a store that never answers, with a message the user can act on", async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise(() => {}), 20_000);
    const check = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(20_000);
    await check;
    vi.useRealTimers();
    expect(storeErrorMessage(new Error("The store timed out after 20 seconds"))).toBe("Couldn't reach the store. Check your connection and try again.");
  });
});
