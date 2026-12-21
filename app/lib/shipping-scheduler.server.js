/**
 * Runs the shipping check for every shop on a timer, so a Shopify order is
 * marked fulfilled (and the customer emailed) soon after Gelato ships it,
 * without anyone pressing "Check shipping now".
 *
 * In-process: when the server sleeps, the check waits until it wakes. Each run
 * is safe to repeat; an order is only ever fulfilled once.
 *
 * SERVER ONLY.
 */

import defaultPrisma from "../db.server.js";
import { toTrimmedString } from "./normalize.js";
import { FULFILLMENT_STATUS } from "./fulfillment-status.js";
import { syncShippedOrders } from "./shipping-sync.server.js";
import { createShopifyFulfillmentClient } from "./shopify-fulfillment.server.js";

/** Minutes between checks from the environment; 0 (or a test run) disables it. */
export function shippingSyncIntervalMs(env = process.env) {
  if (env.NODE_ENV === "test") return 0;

  const raw = toTrimmedString(env.SHIPPING_SYNC_INTERVAL_MINUTES);
  const minutes = raw === "" ? 30 : Number(raw);

  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60 * 1000 : 0;
}

export async function runShippingSyncForAllShops({
  prisma = defaultPrisma,
  getAdmin,
  sync = syncShippedOrders,
}) {
  const rows = await prisma.gelatoOrderItem.findMany({
    where: { status: FULFILLMENT_STATUS.submitted },
    select: { shop: true, gelatoOrderId: true },
  });

  const shops = [
    ...new Set(
      rows.filter((row) => toTrimmedString(row.gelatoOrderId)).map((row) => row.shop),
    ),
  ];

  const result = { shops: shops.length, fulfilled: 0, errors: [] };

  for (const shop of shops) {
    try {
      const admin = await getAdmin(shop);
      const outcome = await sync(
        { shop },
        { prisma, shopify: createShopifyFulfillmentClient(admin) },
      );

      result.fulfilled += outcome.fulfilled;
      result.errors.push(...outcome.errors.map((error) => `${shop}: ${error}`));
    } catch (error) {
      result.errors.push(`${shop}: ${error.message}`);
    }
  }

  return result;
}

/** Start the timer once per server process. */
export function startShippingSyncScheduler(env = process.env) {
  const intervalMs = shippingSyncIntervalMs(env);

  if (!intervalMs || globalThis.__magikpikShippingSync) return;

  const tick = async () => {
    try {
      const { unauthenticated } = await import("../shopify.server.js");
      const result = await runShippingSyncForAllShops({
        getAdmin: async (shop) => (await unauthenticated.admin(shop)).admin,
      });

      if (result.fulfilled > 0 || result.errors.length > 0) {
        console.log(
          `[shipping] ${result.fulfilled} order(s) marked shipped in Shopify`,
          result.errors.length ? `; problems: ${result.errors.join(" | ")}` : "",
        );
      }
    } catch (error) {
      console.error("[shipping] scheduled check failed:", error.message);
    }
  };

  // First check shortly after start, then on the interval.
  const first = setTimeout(tick, 60 * 1000);
  const timer = setInterval(tick, intervalMs);
  first.unref?.();
  timer.unref?.();

  globalThis.__magikpikShippingSync = timer;
}
