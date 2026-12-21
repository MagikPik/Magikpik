import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";
process.env.ARTWORK_SIGNING_SECRET =
  process.env.ARTWORK_SIGNING_SECRET || "test-signing-secret";
process.env.PRINT_FILE_COMPOSITE = "false";

import { createFakePrisma } from "./helpers/fake-prisma.js";

const { colourVariantFor } = await import("../app/lib/order-colour.server.js");
const { submitClaimedItems, processOrderCreated } = await import(
  "../app/lib/fulfillment.server.js"
);

const BLUE = "mug_product_msz_11-oz_mmat_ceramic-blue_cl_4-0";
const PINK = "mug_product_msz_11-oz_mmat_ceramic-pink_cl_4-0";
const BLACK = "mug_product_msz_11-oz_mmat_ceramic-black_cl_4-0";

// The World's Best Award template's colours, as Gelato lists them.
const TEMPLATE = {
  id: "bcef0fea",
  variants: [
    { id: "v-blue", title: "Ceramic Blue", productUid: BLUE },
    { id: "v-pink", title: "Ceramic Pink", productUid: PINK },
    { id: "v-black", title: "Ceramic Black", productUid: BLACK },
  ],
};

test("colourVariantFor picks the template colour named like the Shopify variant", () => {
  assert.deepEqual(colourVariantFor(TEMPLATE.variants, "Ceramic Pink"), {
    gelatoVariantId: "v-pink",
    gelatoProductUid: PINK,
  });
  assert.deepEqual(colourVariantFor(TEMPLATE.variants, "  ceramic black "), {
    gelatoVariantId: "v-black",
    gelatoProductUid: BLACK,
  });
});

test("colourVariantFor returns null when nothing matches", () => {
  assert.equal(colourVariantFor(TEMPLATE.variants, "Ceramic Purple"), null);
  assert.equal(colourVariantFor(TEMPLATE.variants, ""), null);
  assert.equal(colourVariantFor([], "Ceramic Pink"), null);
  // A match without a product UID cannot be ordered, so it is not a match.
  assert.equal(colourVariantFor([{ id: "x", title: "Ceramic Pink" }], "Ceramic Pink"), null);
});

const SHIPPING = {
  firstName: "a",
  lastName: "b",
  addressLine1: "c",
  city: "d",
  postCode: "e",
  country: "GB",
};

function heldRow(prisma, target, lineItemId = "2") {
  return prisma.gelatoOrderItem.create({
    data: {
      shop: "s",
      shopifyOrderId: "1",
      shopifyLineItemId: lineItemId,
      gelatoOrderReferenceId: "r",
      requestPayload: {
        target: {
          gelatoTemplateId: "bcef0fea",
          gelatoVariantId: "v-blue",
          gelatoProductUid: BLUE,
          artworkUrl: "https://app.test/a.png",
          ...target,
        },
        shippingAddress: SHIPPING,
      },
    },
  });
}

async function submit(prisma, record, { order = { id: "1" }, getTemplateDetail } = {}) {
  const sent = [];

  const result = await submitClaimedItems({
    shop: "s",
    order,
    records: [record],
    deps: {
      prisma,
      createGelatoOrder: async (payload) => {
        sent.push(payload);
        return { gelatoOrderId: "g1", status: "created", raw: {} };
      },
      getTemplateDetail:
        getTemplateDetail || (async () => TEMPLATE),
    },
  });

  return { result, sent };
}

test("submission sends the colour the customer bought, not the design's saved one", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma, { shopifyVariantTitle: "Ceramic Pink" });

  const { result, sent } = await submit(prisma, record);

  assert.equal(result.submitted, 1);
  assert.equal(sent[0].items[0].productUid, PINK);
  // What was sent is what the row now records.
  assert.equal(prisma._rows[0].requestPayload.target.gelatoProductUid, PINK);
});

test("an order held before the fix takes its colour from the loaded Shopify order", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma, {}, "21154991931738");

  const { sent } = await submit(prisma, record, {
    order: {
      id: "1",
      line_items: [{ id: "21154991931738", variant_title: "Ceramic Black" }],
    },
  });

  assert.equal(sent[0].items[0].productUid, BLACK);
});

test("the saved colour stays when the variant matches no template colour", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma, { shopifyVariantTitle: "Default Title" });

  const { sent } = await submit(prisma, record);

  assert.equal(sent[0].items[0].productUid, BLUE);
});

test("an unreachable Gelato template never stops the order", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma, { shopifyVariantTitle: "Ceramic Pink" });

  const { result, sent } = await submit(prisma, record, {
    getTemplateDetail: async () => {
      throw new Error("Gelato 503");
    },
  });

  assert.equal(result.submitted, 1);
  assert.equal(sent[0].items[0].productUid, BLUE);
});

test("an incoming order records the Shopify variant title on the row", async () => {
  const prisma = createFakePrisma();

  await processOrderCreated(
    {
      shop: "s",
      order: {
        id: 77,
        name: "#77",
        currency: "GBP",
        line_items: [
          {
            id: 9001,
            product_id: 1001,
            quantity: 1,
            variant_title: "Ceramic Pink",
            properties: [{ name: "_mt_artwork_url", value: "https://app.test/a.png" }],
          },
        ],
      },
    },
    {
      prisma,
      readSettings: async () => ({ orderReviewEnabled: true }),
      findMappingForProduct: async () => ({ id: "m1", gelatoProductUid: BLUE }),
    },
  );

  assert.equal(prisma._rows.length, 1);
  assert.equal(prisma._rows[0].requestPayload.target.shopifyVariantTitle, "Ceramic Pink");
});
