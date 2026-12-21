import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";

import { createFakePrisma } from "./helpers/fake-prisma.js";

const { runShippingSyncForAllShops, shippingSyncIntervalMs } = await import(
  "../app/lib/shipping-scheduler.server.js"
);
const { FULFILLMENT_STATUS } = await import("../app/lib/fulfillment-status.js");

async function row(prisma, shop, overrides = {}) {
  return prisma.gelatoOrderItem.create({
    data: {
      shop,
      shopifyOrderId: `${shop}-o`,
      shopifyLineItemId: `${shop}-${Math.random()}`,
      gelatoOrderReferenceId: "r",
      gelatoOrderId: "g",
      status: FULFILLMENT_STATUS.submitted,
      ...overrides,
    },
  });
}

test("checks each shop with orders at Gelato, once, and one failing shop does not stop the rest", async () => {
  const prisma = createFakePrisma();
  await row(prisma, "a.myshopify.com");
  await row(prisma, "a.myshopify.com");
  await row(prisma, "b.myshopify.com");
  await row(prisma, "c.myshopify.com", { status: FULFILLMENT_STATUS.shipped });
  const synced = [];

  const result = await runShippingSyncForAllShops({
    prisma,
    getAdmin: async (shop) => {
      if (shop === "a.myshopify.com") throw new Error("no offline session");
      return { graphql: async () => ({ json: async () => ({ data: {} }) }) };
    },
    sync: async ({ shop }) => {
      synced.push(shop);
      return { checked: 1, fulfilled: 1, errors: [] };
    },
  });

  assert.deepEqual(synced, ["b.myshopify.com"]);
  assert.equal(result.shops, 2);
  assert.equal(result.fulfilled, 1);
  assert.match(result.errors.join(" "), /a\.myshopify\.com.*no offline session/);
});

test("the check runs every 30 minutes unless configured otherwise, and 0 turns it off", () => {
  assert.equal(shippingSyncIntervalMs({}), 30 * 60 * 1000);
  assert.equal(shippingSyncIntervalMs({ SHIPPING_SYNC_INTERVAL_MINUTES: "10" }), 10 * 60 * 1000);
  assert.equal(shippingSyncIntervalMs({ SHIPPING_SYNC_INTERVAL_MINUTES: "0" }), 0);
  assert.equal(shippingSyncIntervalMs({ NODE_ENV: "test" }), 0);
});
