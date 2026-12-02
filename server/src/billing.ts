// Billing: RevenueCat webhook stub (ARCHITECTURE.md §1).
// Test-mode subscribe actions in actions.ts are preserved exactly as in the
// original (clearly labeled TEST MODE, no payment). Real store billing
// replaces test mode at launch; this endpoint is where RevenueCat reports
// subscription events once it is wired up.
//
// Without REVENUECAT_WEBHOOK_SECRET the endpoint returns 503
// BILLING_NOT_CONFIGURED. With it set, requests must carry
// `Authorization: Bearer <secret>`; valid events update the account_state
// row for the device the event belongs to.
//
// Per-device isolation (ARCHITECTURE.md §9): RevenueCat's `app_user_id`
// MUST be the buyer's anonymous device ID (the same X-Device-Id the app
// sends on every /actions call) — set it when the RevenueCat SDK is
// configured at launch. The webhook updates ONLY the account_state row
// whose device_id matches app_user_id. Before isolation this stub updated
// "the first account row", which with per-device accounts would have
// upgraded a random other device. An event with no (or an unknown)
// app_user_id is acknowledged but applies to nobody.
import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db.js";
import * as schema from "./schema.js";

const PREMIUM_EVENTS = new Set([
  "INITIAL_PURCHASE",
  "RENEWAL",
  "UNCANCELLATION",
  "PRODUCT_CHANGE",
]);
const FREE_EVENTS = new Set([
  "CANCELLATION",
  "EXPIRATION",
  "BILLING_ISSUE",
  "NON_RENEWING_PURCHASE",
]);

export async function handleRevenueCatWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  const secret = process.env.REVENUECAT_WEBHOOK_SECRET;
  if (!secret) {
    res.status(503).json({
      error: {
        code: "BILLING_NOT_CONFIGURED",
        message:
          "RevenueCat billing is not configured yet — set REVENUECAT_WEBHOOK_SECRET to enable the webhook.",
      },
    });
    return;
  }
  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${secret}`) {
    res.status(401).json({
      error: { code: "UNAUTHORIZED", message: "Invalid webhook secret." },
    });
    return;
  }
  const event = (req.body as Record<string, unknown> | undefined)?.event as
    | Record<string, unknown>
    | undefined;
  const type = typeof event?.type === "string" ? event.type : "";
  const productId =
    typeof event?.product_id === "string" ? event.product_id : "";
  // The buyer's anonymous device ID (RevenueCat app_user_id). No match =
  // no account touched: never fall back to "the first row".
  const appUserId =
    typeof event?.app_user_id === "string" ? event.app_user_id : "";
  if (!appUserId) {
    console.warn(
      "RevenueCat webhook: event has no app_user_id — acknowledged, no account updated.",
      type,
    );
    res.json({ ok: true, ignored: "missing app_user_id" });
    return;
  }
  try {
    const rows = await db
      .select()
      .from(schema.accountState)
      .where(eq(schema.accountState.deviceId, appUserId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      console.warn(
        `RevenueCat webhook: no account_state row for device ${appUserId} — acknowledged, no account updated.`,
        type,
      );
      res.json({ ok: true, ignored: "unknown app_user_id" });
      return;
    }
    if (PREMIUM_EVENTS.has(type)) {
      const plan = /year|annual/i.test(productId) ? "yearly" : "monthly";
      await db
        .update(schema.accountState)
        .set({ tier: "premium", plan, trialEndsAt: null })
        .where(eq(schema.accountState.id, row.id));
    } else if (FREE_EVENTS.has(type)) {
      await db
        .update(schema.accountState)
        .set({ tier: "free", plan: null, trialEndsAt: null })
        .where(eq(schema.accountState.id, row.id));
    }
  } catch (e) {
    console.error("RevenueCat webhook: failed to apply event", type, e);
    res.status(500).json({
      error: { code: "WEBHOOK_FAILED", message: "Failed to apply the event." },
    });
    return;
  }
  res.json({ ok: true });
}
