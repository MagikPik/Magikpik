import test from "node:test";
import assert from "node:assert/strict";

const { createShopifyFulfillmentClient } = await import(
  "../app/lib/shopify-fulfillment.server.js"
);

/** A fake Admin API: answers by operation name, records every call. */
function fakeAdmin(handlers) {
  const calls = [];

  return {
    calls,
    async graphql(query, { variables } = {}) {
      const name = query.match(/(?:mutation|query)\s+(\w+)/)?.[1] || "";
      calls.push({ name, variables });
      const handler = handlers[name];
      const body = typeof handler === "function" ? handler(variables, calls) : handler;

      return { json: async () => body || { data: {} } };
    },
  };
}

const FO_RESPONSE = {
  data: {
    order: {
      fulfillmentOrders: {
        nodes: [
          {
            id: "gid://shopify/FulfillmentOrder/1",
            status: "OPEN",
            requestStatus: "UNSUBMITTED",
            supportedActions: [{ action: "MOVE" }],
            assignedLocation: { location: { id: "gid://shopify/Location/gelato", isFulfillmentService: true } },
            lineItems: {
              nodes: [
                {
                  id: "gid://shopify/FulfillmentOrderLineItem/9",
                  remainingQuantity: 1,
                  inventoryItemId: "gid://shopify/InventoryItem/5",
                  lineItem: { id: "gid://shopify/LineItem/21160119304538" },
                },
              ],
            },
          },
        ],
      },
    },
  },
};

test("reads an order's fulfillment orders in the shape the sync plans with", async () => {
  const admin = fakeAdmin({ FulfillmentOrders: FO_RESPONSE });
  const client = createShopifyFulfillmentClient(admin);

  const orders = await client.getFulfillmentOrders("8679920828762");

  assert.equal(admin.calls[0].variables.id, "gid://shopify/Order/8679920828762");
  assert.deepEqual(orders, [
    {
      id: "gid://shopify/FulfillmentOrder/1",
      status: "OPEN",
      requestStatus: "UNSUBMITTED",
      supportedActions: ["MOVE"],
      isFulfillmentService: true,
      lineItems: [
        {
          id: "gid://shopify/FulfillmentOrderLineItem/9",
          lineItemId: "21160119304538",
          remainingQuantity: 1,
          inventoryItemId: "gid://shopify/InventoryItem/5",
        },
      ],
    },
  ]);
});

test("picks the shop's own active location, never a fulfilment service", async () => {
  const admin = fakeAdmin({
    ShopLocations: {
      data: {
        locations: {
          nodes: [
            { id: "gid://shopify/Location/gelato", isActive: true, isFulfillmentService: true, fulfillsOnlineOrders: true },
            { id: "gid://shopify/Location/old", isActive: false, isFulfillmentService: false, fulfillsOnlineOrders: true },
            { id: "gid://shopify/Location/shop", isActive: true, isFulfillmentService: false, fulfillsOnlineOrders: true },
          ],
        },
      },
    },
  });

  assert.equal(
    await createShopifyFulfillmentClient(admin).getMerchantLocationId(),
    "gid://shopify/Location/shop",
  );
});

test("a move refused because the mug is not stocked there activates it and retries once", async () => {
  let attempts = 0;
  const admin = fakeAdmin({
    MoveFulfillmentOrder: () => {
      attempts += 1;
      return attempts === 1
        ? { data: { fulfillmentOrderMove: { movedFulfillmentOrder: null, userErrors: [{ field: ["id"], message: "Inventory item is not stocked at the destination location." }] } } }
        : { data: { fulfillmentOrderMove: { movedFulfillmentOrder: { id: "gid://shopify/FulfillmentOrder/2" }, userErrors: [] } } };
    },
    FulfillmentOrders: FO_RESPONSE,
    ActivateInventory: { data: { inventoryActivate: { inventoryLevel: { id: "x" }, userErrors: [] } } },
  });
  const client = createShopifyFulfillmentClient(admin);

  const moved = await client.moveFulfillmentOrder(
    "gid://shopify/FulfillmentOrder/1",
    "gid://shopify/Location/shop",
    { shopifyOrderId: "8679920828762" },
  );

  assert.equal(moved, "gid://shopify/FulfillmentOrder/2");
  const activation = admin.calls.find((call) => call.name === "ActivateInventory");
  assert.deepEqual(activation.variables, {
    inventoryItemId: "gid://shopify/InventoryItem/5",
    locationId: "gid://shopify/Location/shop",
  });
});

test("creates the fulfillment and surfaces Shopify's own error", async () => {
  const ok = fakeAdmin({
    CreateFulfillment: { data: { fulfillmentCreate: { fulfillment: { id: "gid://shopify/Fulfillment/1", status: "SUCCESS" }, userErrors: [] } } },
  });
  const input = {
    lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: "gid://shopify/FulfillmentOrder/2" }],
    trackingInfo: { number: "KT031086721GB", company: "Royal Mail" },
    notifyCustomer: true,
  };

  const created = await createShopifyFulfillmentClient(ok).createFulfillment(input);
  assert.equal(created.id, "gid://shopify/Fulfillment/1");
  assert.deepEqual(ok.calls[0].variables.fulfillment, input);

  const refused = fakeAdmin({
    CreateFulfillment: { data: { fulfillmentCreate: { fulfillment: null, userErrors: [{ field: null, message: "Fulfillment order is closed" }] } } },
  });

  await assert.rejects(
    createShopifyFulfillmentClient(refused).createFulfillment(input),
    /Fulfillment order is closed/,
  );
});
