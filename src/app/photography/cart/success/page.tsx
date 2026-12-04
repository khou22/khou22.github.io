"use client";

import { useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import { CustomLink } from "@/components/atoms/CustomLink/CustomLink";
import { useCart } from "@/components/organisms/Cart/CartProvider";
import {
  cartItemsToGAItems,
  GA_CURRENCY,
  trackPurchase,
} from "@/utils/analytics/ga";
import { readCartCookie } from "@/utils/cart/cartCookie";
import { PAGES } from "@/utils/pages";

const GTAG_POLL_INTERVAL_MS = 100;
const GTAG_MAX_POLL_ATTEMPTS = 50;

/**
 * Post-checkout landing page. Stripe redirects here after a successful
 * payment (with `?session_id=...`); fires the GA4 and PostHog `purchase` events
 * once per session and clears the cart on arrival. Direct visits without a
 * session ID leave the cart alone.
 */
export default function CheckoutSuccessPage() {
  const { clearCart } = useCart();
  const posthog = usePostHog();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("session_id");
    if (!sessionId) {
      return;
    }

    // Read the cart items before clearing so the purchase event includes the
    // purchased line items and subtotal. Clear immediately so cart state
    // resets right away while cartItems stays in closure.
    const cartItems = readCartCookie();
    clearCart();

    const storageKey = `khou_ga_purchase_${sessionId}`;
    let alreadyTracked = false;
    try {
      alreadyTracked = window.sessionStorage.getItem(storageKey) === "1";
    } catch {
      // Ignore storage errors (e.g. private browsing restrictions).
    }

    if (alreadyTracked) {
      return;
    }

    const { items, value } = cartItemsToGAItems(cartItems);
    posthog?.capture("purchase", {
      transaction_id: sessionId,
      currency: GA_CURRENCY,
      value,
      item_count: items.reduce((sum, item) => sum + (item.quantity ?? 1), 0),
    });

    const markTracked = () => {
      try {
        window.sessionStorage.setItem(storageKey, "1");
      } catch {
        // Ignore storage errors (e.g. private browsing restrictions).
      }
    };

    if (trackPurchase(sessionId, cartItems)) {
      markTracked();
      return;
    }

    // gtag.js loads asynchronously after returning from checkout.stripe.com;
    // retry briefly until window.gtag is ready.
    let attempts = 0;
    const intervalId = window.setInterval(() => {
      attempts += 1;
      if (trackPurchase(sessionId, cartItems)) {
        markTracked();
        window.clearInterval(intervalId);
      } else if (attempts >= GTAG_MAX_POLL_ATTEMPTS) {
        window.clearInterval(intervalId);
      }
    }, GTAG_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [clearCart, posthog]);

  return (
    <main className="mx-auto min-h-[60vh] w-full max-w-2xl px-4 py-12">
      <h1 className="mb-4">Thank you for your order! 📸</h1>
      <p className="mb-2">
        Your payment was successful. You&apos;ll receive a receipt from Stripe
        at the email you provided, and I&apos;ll be in touch about your prints
        shortly.
      </p>
      <p className="mb-8">
        Questions about your order?{" "}
        <CustomLink href={PAGES.CONTACT}>Get in touch</CustomLink>.
      </p>
      <CustomLink href={PAGES.PHOTOGRAPHY.HOME}>
        Continue browsing photography
      </CustomLink>
    </main>
  );
}
