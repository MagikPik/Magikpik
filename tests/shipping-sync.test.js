import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";

import { createFakePrisma } from "./helpers/fake-prisma.js";

const {
  carrierName,
  shipmentFromGelatoOrder,
  planShopifyFulfillment,
  syncShippedOrders,
} = await import("../app/lib/shipping-sync.server.js");
const { FULFILLMENT_STATUS } = await import("../app/lib/fulfillment-status.js");

// Order #1007 as Gelato returned it once shipped (trimmed).
function shippedGelatoOrder(overrides = {}) {
  return {
    id: "583ab0b4",
    fulfillmentStatus: "shipped",
    items: [{ id: "item-1", itemReferenceId: "21160119304538", fulfillmentStatus: "shipped" }],
    shipment: {
      shipmentMethodName: "RoyalMail C&D Tracked 48",
      packages: [
        {
          orderItemIds: ["item-1"],
          trackingCode: "KT031086721GB",
          trackingUrl: "https://www.royalmail.com/track-your-item?trackNumber=KT031086721GB",
        },
      ],
    },
    ...overrides,
  };
}

test("carrierName turns Gelato's shipping method into the carrier Shopify knows", () => {
  assert.equal(carrierName("RoyalMail C&D Tracked 48"), "Royal Mail");
  assert.equal(carrierName("EVRI 24 Parcels"), "Evri");
  assert.equal(carrierName("DPD Next Day"), "DPD UK");
  assert.equal(carrierName("Some Local Courier"), "Some Local Courier");
  assert.equal(carrierName(""), "");
});

test("a shipped Gelato order gives the tracking for each Shopify line", () => {
  assert.deepEqual(shipmentFromGelatoOrder(shippedGelatoOrder()), {
    shipped: true,
    lines: [
      {
        shopifyLineItemId: "21160119304538",
        number: "KT031086721GB",
        url: "https://www.royalmail.com/track-your-item?trackNumber=KT031086721GB",
        company: "Royal Mail",
      },
    ],
  });
});

test("delivered counts as shipped; anything earlier does not", () => {
  assert.equal(shipmentFromGelatoOrder(shippedGelatoOrder({ fulfillmentStatus: "delivered" })).shipped, true);

  for (const status of ["created", "passed", "printed", "in_production", "canceled"]) {
    const result = shipmentFromGelatoOrder(
      shippedGelatoOrder({
        fulfillmentStatus: status,
        items: [{ id: "item-1", itemReferenceId: "1", fulfillmentStatus: status }],
      }),
    );
    assert.equal(result.shipped, false, status);
    assert.deepEqual(result.lines, []);
  }
});

// A fulfillment order as the Shopify query returns it, normalised.
function fo(overrides = {}) {
  return {
    id: "gid://shopify/FulfillmentOrder/1",
    status: "OPEN",
    supportedActions: ["CREATE_FULFILLMENT", "MOVE"],
    isFulfillmentService: false,
    lineItems: [{ id: "gid://shopify/FulfillmentOrderLineItem/9", lineItemId: "21160119304538", remainingQuantity: 1 }],
    ...overrides,
  };
}

test("an order at the store's own location is fulfilled directly", () => {
  const plan = planShopifyFulfillment([fo()], ["21160119304538"]);

  assert.deepEqual(plan.fulfill, [
    {
      fulfillmentOrderId: "gid://shopify/FulfillmentOrder/1",
      fulfillmentOrderLineItems: [{ id: "gid://shopify/FulfillmentOrderLineItem/9", quantity: 1 }],
    },
  ]);
  assert.deepEqual(plan.move, []);
  assert.deepEqual(plan.blocked, []);
});

test("an order still at Gelato's location is moved first", () => {
  const plan = planShopifyFulfillment(
    [fo({ isFulfillmentService: true, supportedActions: ["MOVE"] })],
    ["21160119304538"],
  );

  assert.deepEqual(plan.move, ["gid://shopify/FulfillmentOrder/1"]);
  assert.deepEqual(plan.fulfill, []);
});

test("lines that are not ours, already fulfilled, or locked are left alone", () => {
  const plan = planShopifyFulfillment(
    [
      fo({ id: "other", lineItems: [{ id: "x", lineItemId: "999", remainingQuantity: 1 }] }),
      fo({ id: "done", lineItems: [{ id: "y", lineItemId: "21160119304538", remainingQuantity: 0 }] }),
      fo({ id: "locked", isFulfillmentService: true, supportedActions: [] }),
    ],
    ["21160119304538"],
  );

  assert.deepEqual(plan.fulfill, []);
  assert.deepEqual(plan.move, []);
  assert.deepEqual(plan.blocked, ["locked"]);
});

function submittedRow(prisma, overrides = {}) {
  return prisma.gelatoOrderItem.create({
    data: {
      shop: "s",
      shopifyOrderId: "8679920828762",
      shopifyOrderName: "#1007",
      shopifyLineItemId: "21160119304538",
      gelatoOrderReferenceId: "1007",
      gelatoOrderId: "583ab0b4",
      status: FULFILLMENT_STATUS.submitted,
      requestPayload: { target: {} },
      ...overrides,
    },
  });
}

function fakeShopify(fulfillmentOrders) {
  const calls = { moved: [], created: [] };

  return {
    calls,
    getFulfillmentOrders: async () => fulfillmentOrders,
    getMerchantLocationId: async () => "gid://shopify/Location/shop",
    moveFulfillmentOrder: async (id, locationId) => {
      calls.moved.push({ id, locationId });
      return "gid://shopify/FulfillmentOrder/moved";
    },
    createFulfillment: async (input) => {
      calls.created.push(input);
      return { id: "gid://shopify/Fulfillment/1" };
    },
  };
}

test("a shipped order is marked fulfilled in Shopify with tracking, and the customer is told", async () => {
  const prisma = createFakePrisma();
  await submittedRow(prisma);
  const shopify = fakeShopify([fo()]);

  const result = await syncShippedOrders(
    { shop: "s" },
    { prisma, shopify, getGelatoOrder: async () => shippedGelatoOrder() },
  );

  assert.equal(result.fulfilled, 1);
  assert.deepEqual(shopify.calls.created, [
    {
      lineItemsByFulfillmentOrder: [
        {
          fulfillmentOrderId: "gid://shopify/FulfillmentOrder/1",
          fulfillmentOrderLineItems: [{ id: "gid://shopify/FulfillmentOrderLineItem/9", quantity: 1 }],
        },
      ],
      trackingInfo: {
        number: "KT031086721GB",
        url: "https://www.royalmail.com/track-your-item?trackNumber=KT031086721GB",
        company: "Royal Mail",
      },
      notifyCustomer: true,
    },
  ]);

  const row = prisma._rows[0];
  assert.equal(row.status, FULFILLMENT_STATUS.shipped);
  assert.equal(row.gelatoOrderStatus, "shipped");
  assert.equal(row.requestPayload.shipping.number, "KT031086721GB");
});

test("an order at Gelato's location is moved to the shop, then fulfilled", async () => {
  const prisma = createFakePrisma();
  await submittedRow(prisma);
  const shopify = fakeShopify([fo({ isFulfillmentService: true, supportedActions: ["MOVE"] })]);
  // After the move Shopify returns the moved order at the shop's location.
  let moved = false;
  shopify.getFulfillmentOrders = async () =>
    moved
      ? [fo({ id: "gid://shopify/FulfillmentOrder/moved" })]
      : [fo({ isFulfillmentService: true, supportedActions: ["MOVE"] })];
  const move = shopify.moveFulfillmentOrder;
  shopify.moveFulfillmentOrder = async (...args) => {
    moved = true;
    return move(...args);
  };

  const result = await syncShippedOrders(
    { shop: "s" },
    { prisma, shopify, getGelatoOrder: async () => shippedGelatoOrder() },
  );

  assert.equal(result.fulfilled, 1);
  assert.deepEqual(shopify.calls.moved, [
    { id: "gid://shopify/FulfillmentOrder/1", locationId: "gid://shopify/Location/shop" },
  ]);
  assert.equal(
    shopify.calls.created[0].lineItemsByFulfillmentOrder[0].fulfillmentOrderId,
    "gid://shopify/FulfillmentOrder/moved",
  );
});

test("an order Gelato has not shipped yet is left untouched", async () => {
  const prisma = createFakePrisma();
  await submittedRow(prisma);
  const shopify = fakeShopify([fo()]);

  const result = await syncShippedOrders(
    { shop: "s" },
    {
      prisma,
      shopify,
      getGelatoOrder: async () =>
        shippedGelatoOrder({
          fulfillmentStatus: "printed",
          items: [{ id: "item-1", itemReferenceId: "21160119304538", fulfillmentStatus: "printed" }],
        }),
    },
  );

  assert.equal(result.fulfilled, 0);
  assert.deepEqual(shopify.calls.created, []);
  assert.equal(prisma._rows[0].status, FULFILLMENT_STATUS.submitted);
  assert.equal(prisma._rows[0].gelatoOrderStatus, "printed");
});

test("a Shopify error is recorded and the order is tried again next time", async () => {
  const prisma = createFakePrisma();
  await submittedRow(prisma);
  const shopify = fakeShopify([fo({ isFulfillmentService: true, supportedActions: [] })]);

  const result = await syncShippedOrders(
    { shop: "s" },
    { prisma, shopify, getGelatoOrder: async () => shippedGelatoOrder() },
  );

  assert.equal(result.fulfilled, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(prisma._rows[0].status, FULFILLMENT_STATUS.submitted);
  assert.match(prisma._rows[0].requestPayload.shipping.error, /could not be marked fulfilled/i);
});

test("rows that are not submitted, or already shipped, are never looked at", async () => {
  const prisma = createFakePrisma();
  await submittedRow(prisma, { status: FULFILLMENT_STATUS.pendingReview, shopifyLineItemId: "a" });
  await submittedRow(prisma, { status: FULFILLMENT_STATUS.shipped, shopifyLineItemId: "b" });
  let asked = 0;

  await syncShippedOrders(
    { shop: "s" },
    {
      prisma,
      shopify: fakeShopify([]),
      getGelatoOrder: async () => {
        asked += 1;
        return shippedGelatoOrder();
      },
    },
  );

  assert.equal(asked, 0);
});
