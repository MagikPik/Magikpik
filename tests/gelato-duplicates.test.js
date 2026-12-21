import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";
process.env.PRINT_FILE_COMPOSITE = "false";

import { createFakePrisma } from "./helpers/fake-prisma.js";

const {
  orderNumberReference,
  isGelatoShopifyDuplicate,
  cancelGelatoShopifyDuplicates,
} = await import("../app/lib/gelato-duplicates.server.js");
const { submitClaimedItems } = await import("../app/lib/fulfillment.server.js");
const { FULFILLMENT_STATUS } = await import("../app/lib/fulfillment-status.js");

test("orderNumberReference is the Shopify order number without the #", () => {
  assert.equal(orderNumberReference("#1007"), "1007");
  assert.equal(orderNumberReference(" 1007 "), "1007");
  assert.equal(orderNumberReference(""), "");
  assert.equal(orderNumberReference(null), "");
});

// Gelato's own Shopify app's copy of order #1007, as the API returns it.
function gelatoAppCopy(overrides = {}) {
  return {
    id: "dup-1",
    orderReferenceId: "1007",
    channel: "shopify",
    orderType: "pending_personalization",
    fulfillmentStatus: "pending_personalization",
    metadata: [{ key: "externalOrderId", value: "8679920828762" }],
    items: [{ itemReferenceId: "21160119304538", files: [] }],
    ...overrides,
  };
}

const ORDER = { shopifyOrderId: "8679920828762", orderNumber: "1007" };

test("recognises Gelato's own unpersonalised copy of the same Shopify order", () => {
  assert.equal(isGelatoShopifyDuplicate(gelatoAppCopy(), ORDER), true);
});

test("never treats anything else as the duplicate", () => {
  // Our own order.
  assert.equal(isGelatoShopifyDuplicate(gelatoAppCopy({ channel: "api" }), ORDER), false);
  // A different Shopify order that happens to share the number.
  assert.equal(
    isGelatoShopifyDuplicate(
      gelatoAppCopy({ metadata: [{ key: "externalOrderId", value: "999" }] }),
      ORDER,
    ),
    false,
  );
  // Already personalised: it has a print file and may be printing.
  assert.equal(
    isGelatoShopifyDuplicate(
      gelatoAppCopy({ items: [{ itemReferenceId: "x", files: [{ url: "https://f" }] }] }),
      ORDER,
    ),
    false,
  );
  // Moved on from pending personalisation.
  assert.equal(
    isGelatoShopifyDuplicate(
      gelatoAppCopy({ orderType: "order", fulfillmentStatus: "passed" }),
      ORDER,
    ),
    false,
  );
  // Already cancelled: Gelato keeps the order type but the status moves on.
  assert.equal(
    isGelatoShopifyDuplicate(gelatoAppCopy({ fulfillmentStatus: "canceled" }), ORDER),
    false,
  );
  // Different number.
  assert.equal(isGelatoShopifyDuplicate(gelatoAppCopy({ orderReferenceId: "1008" }), ORDER), false);
});

test("cancels only the duplicate and never the order we just sent", async () => {
  const cancelled = [];
  const listed = [
    gelatoAppCopy(),
    gelatoAppCopy({ id: "ours", channel: "api" }),
  ];

  const result = await cancelGelatoShopifyDuplicates(
    { ...ORDER, keepGelatoOrderId: "ours" },
    {
      search: async (text) => {
        assert.equal(text, "1007");
        return listed.map(({ id, orderReferenceId, channel }) => ({ id, orderReferenceId, channel }));
      },
      get: async (id) => listed.find((o) => o.id === id),
      cancel: async (id) => cancelled.push(id),
    },
  );

  assert.deepEqual(cancelled, ["dup-1"]);
  assert.deepEqual(result.cancelled, ["dup-1"]);
});

test("a Gelato error while cleaning up is reported, not thrown", async () => {
  const result = await cancelGelatoShopifyDuplicates(ORDER, {
    search: async () => {
      throw new Error("Gelato 503");
    },
    get: async () => null,
    cancel: async () => {},
  });

  assert.deepEqual(result.cancelled, []);
  assert.match(result.error, /503/);
});

const SHIPPING = {
  firstName: "a",
  lastName: "b",
  addressLine1: "c",
  city: "d",
  postCode: "e",
  country: "GB",
};

function heldRow(prisma) {
  return prisma.gelatoOrderItem.create({
    data: {
      shop: "s",
      shopifyOrderId: "8679920828762",
      shopifyOrderName: "#1007",
      shopifyLineItemId: "21160119304538",
      gelatoOrderReferenceId: "shopify-s-8679920828762",
      requestPayload: {
        target: { gelatoProductUid: "u", artworkUrl: "https://app.test/a.png" },
        shippingAddress: SHIPPING,
      },
    },
  });
}

test("submission labels the Gelato order with the Shopify number and removes Gelato's copy", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma);
  const sent = [];
  const cleanups = [];

  const result = await submitClaimedItems({
    shop: "s",
    order: { id: "8679920828762" },
    records: [record],
    deps: {
      prisma,
      createGelatoOrder: async (payload) => {
        sent.push(payload);
        return {
          gelatoOrderId: "ours",
          status: "created",
          raw: { id: "ours", items: [{ itemReferenceId: "21160119304538" }] },
        };
      },
      cancelGelatoDuplicates: async (args) => {
        cleanups.push(args);
        return { cancelled: ["dup-1"] };
      },
    },
  });

  assert.equal(result.submitted, 1);
  assert.equal(sent[0].orderReferenceId, "1007");
  assert.equal(prisma._rows[0].gelatoOrderReferenceId, "1007");
  assert.deepEqual(cleanups, [
    { shopifyOrderId: "8679920828762", orderNumber: "1007", keepGelatoOrderId: "ours" },
  ]);
});

test("a failed clean-up never undoes the submission", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma);

  const result = await submitClaimedItems({
    shop: "s",
    order: { id: "8679920828762" },
    records: [record],
    deps: {
      prisma,
      createGelatoOrder: async () => ({ gelatoOrderId: "ours", status: "created", raw: {} }),
      cancelGelatoDuplicates: async () => {
        throw new Error("boom");
      },
    },
  });

  assert.equal(result.submitted, 1);
  assert.equal(prisma._rows[0].status, FULFILLMENT_STATUS.submitted);
});

test("an order number Gelato already holds for a different order is failed, not merged", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma);

  // Gelato de-duplicates on the reference and hands back the older order.
  const result = await submitClaimedItems({
    shop: "s",
    order: { id: "8679920828762" },
    records: [record],
    deps: {
      prisma,
      createGelatoOrder: async () => ({
        gelatoOrderId: "someone-elses",
        status: "passed",
        raw: { id: "someone-elses", items: [{ itemReferenceId: "other-line" }] },
      }),
    },
  });

  assert.equal(result.submitted, 0);
  assert.equal(prisma._rows[0].status, FULFILLMENT_STATUS.failed);
  assert.match(prisma._rows[0].lastError, /1007/);
});
