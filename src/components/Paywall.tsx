import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import type { Product } from "@capgo/native-purchases";
import { ArrowLeft, Check, Loader2, Ticket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useTier, setTier, TEST_UNLOCK_ALL, SHOW_TEST_NOTICE } from "@/hooks/useTier";
import {
  canRedeemOfferCode,
  getPlanProducts,
  manageSubscription,
  planLoadOutcome,
  STORE_TIMEOUT_MS,
  withTimeout,
  purchasePlan,
  redeemOfferCode,
  restorePurchases,
  storeBillingAvailable,
  type PaidTier,
  type Tier,
} from "@/lib/subscription";

interface PlanInfo {
  tier: Tier;
  name: string;
  /** Features this plan adds on top of the one before it. `soon` = not built yet. */
  features: { label: string; soon?: boolean }[];
}

const PLANS: PlanInfo[] = [
  {
    tier: "free",
    name: "Free",
    features: [
      { label: "End-to-end encrypted one-to-one chat" },
      { label: "Delete after read" },
      { label: "Screen lock" },
    ],
  },
  {
    tier: "standard",
    name: "Standard",
    features: [{ label: "Everything in Free" }, { label: "Encrypted group chats" }, { label: "Locked notepad (fingerprint, face or PIN)" }, { label: "Voice messages" }],
  },
  {
    tier: "premium",
    name: "Premium",
    features: [
      { label: "Everything in Standard" },
      { label: "Sentry Mode panic PIN that wipes the app and your account" },
      { label: "Scrambled messages that need your fingerprint, face or PIN" },
      { label: "App disguise: Calculator, Notes or Weather" },
      { label: "Voice calls with voice filter" },
      { label: "Voice filter on voice messages" },
      { label: "Decoy notes list in front of your locked notepad" },
      { label: "Pin drops: share a location in chats and groups" },
      { label: "Vanishing groups: messages, photos and videos wiped after 48 hours" },
    ],
  },
];

const isUserCancel = (e: unknown) => /cancel/i.test(e instanceof Error ? e.message : String(e));

const Paywall = () => {
  const navigate = useNavigate();
  const { tier: currentTier } = useTier();
  const [products, setProducts] = useState<Partial<Record<PaidTier, Product | null>>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<PaidTier | "restore" | "redeem" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const isIOS = Capacitor.getPlatform() === "ios";
  const storeName = isIOS ? "Apple ID" : "Google Play account";

  const loadProducts = useCallback(async () => {
    if (!storeBillingAvailable()) return;
    setLoading(true);
    setMessage(null);
    // Both plans in one request: separate overlapping requests cut each other off on Android.
    // A billing connection that never answers would otherwise leave the plans without buttons.
    const [result] = await Promise.allSettled([withTimeout(getPlanProducts(), STORE_TIMEOUT_MS)]);
    if (result.status === "rejected") console.error("Store product query failed", result.reason);
    const outcome = planLoadOutcome(Capacitor.getPlatform(), result);
    setProducts(outcome.products);
    setMessage(outcome.message);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const run = async (kind: PaidTier | "restore" | "redeem", action: () => Promise<Tier>, noneFound: string) => {
    setBusy(kind);
    setMessage(null);
    try {
      const tier = await action();
      setTier(tier);
      if (tier === "free") setMessage(noneFound);
    } catch (e) {
      if (!isUserCancel(e)) setMessage(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const choosePlan = (tier: PaidTier) => {
    // Play can't swap one subscription for another through our billing plugin, so buying a
    // second plan would bill for both. Send Android subscribers to cancel first.
    if (!isIOS && currentTier !== "free") {
      setMessage(
        `To switch plans, cancel your current plan in Google Play, then choose ${tier === "premium" ? "Premium" : "Standard"} here. You keep your current plan until the end of the period you've paid for.`
      );
      return;
    }
    void run(tier, () => purchasePlan(tier), "The purchase didn't complete. You haven't been charged.");
  };

  return (
    <div className="dark flex flex-col h-screen bg-background">
      <div className="flex items-center gap-3 p-4 border-b bg-card/50 backdrop-blur-sm">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Back" className="text-foreground hover:text-foreground">
          <ArrowLeft className="h-5 w-5 text-primary" />
        </Button>
        <h1 className="text-lg font-semibold text-foreground">Plans</h1>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 max-w-md w-full mx-auto flex flex-col gap-4">
        {SHOW_TEST_NOTICE && (
          <p className="text-sm text-center rounded-lg border border-amber-500/50 bg-amber-500/10 text-amber-300 p-3">
            Test build: every Premium feature is unlocked without a purchase.
          </p>
        )}

        {!TEST_UNLOCK_ALL && !storeBillingAvailable() && (
          <p className="text-sm text-muted-foreground text-center">
            The web version runs on the Free plan. Standard and Premium are available in the Phantom app for iPhone and Android.
          </p>
        )}

        {message && (
          <p role="alert" className="text-sm text-center rounded-lg border border-destructive/50 bg-destructive/10 text-destructive p-3">
            {message}
          </p>
        )}

        {PLANS.map((plan) => {
          const product = plan.tier === "free" ? null : products[plan.tier];
          const isCurrent = plan.tier === currentTier;
          const canChoose = plan.tier !== "free" && !isCurrent && !!product && !busy;
          const unavailable = plan.tier !== "free" && !isCurrent && !loading && !product && storeBillingAvailable();
          return (
            <Card
              key={plan.tier}
              className={`${isCurrent ? "border-primary" : ""} ${canChoose ? "cursor-pointer active:border-primary" : ""}`}
              // The whole card picks the plan, not only its button.
              onClick={canChoose ? () => choosePlan(plan.tier as PaidTier) : undefined}
            >
              <CardContent className="pt-6 space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-lg font-semibold text-foreground flex items-center gap-2">
                    {plan.name}
                    {isCurrent && <Badge variant="secondary">Current plan</Badge>}
                  </p>
                  <p className="text-sm text-foreground">
                    {plan.tier === "free" ? (
                      "Free"
                    ) : loading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    ) : product ? (
                      <>
                        <span className="text-xl font-semibold">{product.priceString}</span>
                        <span className="text-muted-foreground"> / month</span>
                      </>
                    ) : null}
                  </p>
                </div>

                <ul className="space-y-2 text-sm text-foreground">
                  {plan.features.map((f) => (
                    <li key={f.label} className="flex gap-2">
                      <Check className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                      <span>
                        {f.label}
                        {f.soon && <span className="text-xs text-muted-foreground"> (coming soon)</span>}
                      </span>
                    </li>
                  ))}
                </ul>

                {plan.tier !== "free" && !isCurrent && product && (
                  <Button
                    className="w-full"
                    size="lg"
                    disabled={!!busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      choosePlan(plan.tier as PaidTier);
                    }}
                  >
                    {busy === plan.tier ? <Loader2 className="h-4 w-4 animate-spin" /> : `Choose ${plan.name}`}
                  </Button>
                )}
                {unavailable && (
                  <p className="text-sm text-center rounded-md border border-dashed border-muted-foreground/40 text-muted-foreground p-3">
                    {isIOS ? "The App Store" : "Google Play"} hasn&apos;t made this plan available yet. Tap Try again below, or check back later.
                  </p>
                )}
              </CardContent>
            </Card>
          );
        })}

        <div className="flex flex-col gap-1">
          {!loading && storeBillingAvailable() && (!products.standard || !products.premium) && (
            <Button variant="outline" size="sm" onClick={loadProducts}>
              Try again
            </Button>
          )}
          {currentTier !== "free" && (
            <Button variant="ghost" size="sm" onClick={() => void manageSubscription()}>
              Manage or cancel subscription
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={!!busy}
            onClick={() => run("restore", restorePurchases, `No active subscription found for this ${storeName}.`)}
          >
            {busy === "restore" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Restore Purchases"}
          </Button>
          {canRedeemOfferCode() && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!!busy}
              onClick={() =>
                run(
                  "redeem",
                  async () => {
                    await redeemOfferCode();
                    return restorePurchases();
                  },
                  "Once your code is redeemed, tap Restore Purchases."
                )
              }
            >
              <Ticket className="h-4 w-4 mr-2" /> Redeem Code
            </Button>
          )}
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground text-center">
          Standard and Premium are monthly auto-renewing subscriptions. Payment is charged to your {storeName} when you confirm the purchase.
          {isIOS
            ? " It renews automatically unless you cancel at least 24 hours before the end of the current period, and your account is charged for renewal within 24 hours before that."
            : " It renews automatically each month until you cancel."}{" "}
          Manage or cancel at any time in your {isIOS ? "App Store account settings" : "Google Play subscriptions"}.
        </p>

        <p className="text-[11px] text-center space-x-3">
          <a href="/legal/terms.html" className="text-primary underline">Terms of Service</a>
          <a href="/legal/privacy.html" className="text-primary underline">Privacy Policy</a>
        </p>
      </div>
    </div>
  );
};

export default Paywall;
