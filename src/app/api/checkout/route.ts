import { NextRequest } from "next/server";
import Stripe from "stripe";
import { photoPricing } from "@/constants/photoPricing";
import { PhotoTags } from "@/constants/photoTags/photoTags";
import { getTagsForPhotoIDs } from "@/data/photos/photoDbManager";
import {
  CartItem,
  MAX_CART_LINES,
  MAX_ITEM_QTY,
} from "@/utils/cart/cartCookie";
import { castPhotoID, isThumbnail, PhotoIdType } from "@/utils/cdn/cdnAssets";
import { PAGES } from "@/utils/pages";
import { getPrintProduct } from "@/utils/printProduct";
import { siteMetadata } from "@/constants/siteMetadata";

export type CheckoutRequest = {
  items: CartItem[];
};

/**
 * Vercel serverless function timeout. The default (10s on Hobby) is tight
 * for a Stripe API round-trip plus SDK retries; 60s is allowed on all plans.
 */
export const maxDuration = 60;

/**
 * Creates a Stripe Checkout Session for the given cart. The client only sends
 * `{photoID, variantId, qty}` — prices are always re-derived server-side from
 * `photoPricing`, so cart tampering is not possible.
 */
export async function POST(request: NextRequest) {
  try {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error("No Stripe secret key found");
    }
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

    let body: CheckoutRequest;
    try {
      body = await request.json();
    } catch {
      throw new CheckoutValidationError("Invalid request body");
    }
    if (
      !body ||
      typeof body !== "object" ||
      !Array.isArray(body.items) ||
      body.items.length === 0
    ) {
      return new Response("Cart is empty", { status: 400 });
    }
    if (body.items.length > MAX_CART_LINES) {
      return new Response("Too many items in cart", { status: 400 });
    }

    // Validate items and merge duplicate (photoID, variantId) entries so a
    // hand-crafted request cannot bypass MAX_ITEM_QTY via duplicate lines.
    const mergedItems = new Map<
      string,
      {
        photoID: PhotoIdType;
        variant: (typeof photoPricing)[number];
        qty: number;
      }
    >();

    for (const item of body.items) {
      if (!item || typeof item !== "object") {
        throw new CheckoutValidationError("Invalid cart item");
      }
      const photoID =
        typeof item.photoID === "string" ? castPhotoID(item.photoID) : null;
      if (
        !photoID ||
        isThumbnail(photoID) ||
        !photoID.startsWith("photography/") ||
        !photoID.endsWith("_jpg")
      ) {
        throw new CheckoutValidationError(`Unknown photo: ${item.photoID}`);
      }

      const variant = photoPricing.find((v) => v.id === item.variantId);
      if (!variant || !variant.inStock) {
        throw new CheckoutValidationError(
          `Unavailable print variant: ${item.variantId}`,
        );
      }

      if (!Number.isInteger(item.qty) || item.qty < 1) {
        throw new CheckoutValidationError(
          `Invalid quantity for ${item.variantId}`,
        );
      }

      const key = `${photoID}::${variant.id}`;
      const existing = mergedItems.get(key);
      if (existing) {
        existing.qty = Math.min(existing.qty + item.qty, MAX_ITEM_QTY);
      } else {
        mergedItems.set(key, {
          photoID,
          variant,
          qty: Math.min(item.qty, MAX_ITEM_QTY),
        });
      }
    }

    // The product page hides the "Add to cart" button for photos tagged
    // NotForSale; enforce the same rule here in a single batched DB query.
    const uniquePhotoIDs = Array.from(mergedItems.values()).map(
      (entry) => entry.photoID,
    );
    const tagsByPhotoID = await getTagsForPhotoIDs(uniquePhotoIDs);

    const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
    for (const { photoID, variant, qty } of Array.from(mergedItems.values())) {
      const tags = tagsByPhotoID.get(photoID) ?? [];
      if (tags.includes(PhotoTags.NotForSale)) {
        throw new CheckoutValidationError(`Photo is not for sale: ${photoID}`);
      }

      const product = getPrintProduct(photoID, variant);
      line_items.push({
        quantity: qty,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(variant.price * 100),
          product_data: {
            name: product.name,
            description: product.description,
            images: [product.image],
            metadata: {
              photoID,
              variantId: variant.id,
            },
          },
        },
      });
    }

    // Send the customer back to the canonical domain in production. Everywhere
    // else (local dev, Vercel preview deployments) redirect to the origin the
    // checkout started on so test payments don't land on the live site.
    const baseUrl =
      process.env.VERCEL_ENV === "production"
        ? siteMetadata.siteUrl
        : request.nextUrl.origin;
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items,
      success_url: `${baseUrl}${PAGES.PHOTOGRAPHY.CHECKOUT_SUCCESS}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}${PAGES.PHOTOGRAPHY.CART}`,
      allow_promotion_codes: true,
      shipping_address_collection: { allowed_countries: ["US"] },
      invoice_creation: { enabled: true },
      // Shipping cost is configured in the Stripe Dashboard (optional).
      ...(process.env.STRIPE_SHIPPING_RATE_ID
        ? {
            shipping_options: [
              { shipping_rate: process.env.STRIPE_SHIPPING_RATE_ID },
            ],
          }
        : {}),
    });

    return Response.json({ url: session.url });
  } catch (error) {
    console.error("Error creating checkout session:", error);
    if (error instanceof CheckoutValidationError) {
      return new Response(error.message, { status: 400 });
    }
    return new Response("Failed to create checkout session", { status: 500 });
  }
}

class CheckoutValidationError extends Error {}
