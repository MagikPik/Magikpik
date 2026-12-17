import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";
process.env.ARTWORK_SIGNING_SECRET =
  process.env.ARTWORK_SIGNING_SECRET || "test-signing-secret";
process.env.PRINT_FILE_COMPOSITE = "true";

import { createFakePrisma } from "./helpers/fake-prisma.js";

const { appendNoteLines, publishPrintFile } = await import(
  "../app/lib/order-print-file.server.js"
);
const { submitClaimedItems } = await import("../app/lib/fulfillment.server.js");
const { FULFILLMENT_STATUS } = await import("../app/lib/fulfillment-status.js");

/** A fake Admin API client: records every call, answers from `responses`. */
function fakeAdmin(responses = {}) {
  const calls = [];

  return {
    calls,
    async graphql(query, { variables } = {}) {
      const name = query.match(/(?:mutation|query)\s+(\w+)/)?.[1] || "";
      calls.push({ name, variables });
      const body = responses[name] || { data: {} };

      if (body instanceof Error) throw body;

      return { json: async () => body };
    },
  };
}

const ONE = [{ printFileUrl: "https://x/p.png", gelatoOrderId: "g1" }];

test("appendNoteLines keeps the customer note and adds one line per item", () => {
  assert.equal(
    appendNoteLines("Gift wrap please", ONE),
    "Gift wrap please\n\nPrint file sent to Gelato (order g1): https://x/p.png",
  );
  assert.equal(
    appendNoteLines("", ONE),
    "Print file sent to Gelato (order g1): https://x/p.png",
  );
});

test("note line is not duplicated", () => {
  const once = appendNoteLines("Gift wrap please", ONE);

  assert.equal(appendNoteLines(once, ONE), once);
  // A re-signed URL for the same Gelato order is still the same line.
  assert.equal(
    appendNoteLines(once, [{ printFileUrl: "https://x/p.png?sig=new", gelatoOrderId: "g1" }]),
    once,
  );
});

test("publishes every item's print file", async () => {
  const admin = fakeAdmin({
    OrderNote: { data: { order: { note: "Gift wrap please" } } },
  });

  const result = await publishPrintFile(admin, {
    shopifyOrderId: "8666942767450",
    items: [
      { printFileUrl: "https://x/a.png", gelatoOrderId: "g1" },
      { printFileUrl: "https://x/b.png", gelatoOrderId: "g1" },
    ],
  });

  assert.equal(result.ok, true);

  const set = admin.calls.find((call) => call.name === "SetPrintFiles");
  const [metafield] = set.variables.metafields;
  assert.equal(metafield.ownerId, "gid://shopify/Order/8666942767450");
  assert.equal(metafield.namespace, "magikpik");
  assert.equal(metafield.key, "print_files");
  assert.equal(metafield.type, "list.url");
  assert.deepEqual(JSON.parse(metafield.value), ["https://x/a.png", "https://x/b.png"]);

  const note = admin.calls.find((call) => call.name === "UpdateOrderNote");
  assert.match(note.variables.input.note, /^Gift wrap please\n\n/);
  assert.match(note.variables.input.note, /https:\/\/x\/a\.png/);
  assert.match(note.variables.input.note, /https:\/\/x\/b\.png/);
});

test("creates the pinned definition once", async () => {
  const admin = fakeAdmin({
    CreatePrintFileDefinition: {
      data: {
        metafieldDefinitionCreate: {
          createdDefinition: null,
          userErrors: [{ code: "TAKEN", message: "Key is in use" }],
        },
      },
    },
    OrderNote: { data: { order: { note: null } } },
  });

  const result = await publishPrintFile(admin, { shopifyOrderId: "1", items: ONE });

  assert.equal(result.ok, true);

  const create = admin.calls.find((call) => call.name === "CreatePrintFileDefinition");
  assert.equal(create.variables.definition.pin, true);
  assert.equal(create.variables.definition.ownerType, "ORDER");
  assert.equal(create.variables.definition.name, "Print file");
});

test("publish reports a failure without throwing", async () => {
  const admin = fakeAdmin({ OrderNote: new Error("Access denied for order field") });

  const result = await publishPrintFile(admin, { shopifyOrderId: "1", items: ONE });

  assert.equal(result.ok, false);
  assert.match(result.error, /Access denied/);
});

function heldRow(prisma) {
  return prisma.gelatoOrderItem.create({
    data: {
      shop: "s",
      shopifyOrderId: "1",
      shopifyLineItemId: "2",
      gelatoOrderReferenceId: "r",
      requestPayload: {
        target: {
          gelatoProductUid: "u",
          printFileKey: "printfiles/s/p.png",
          artworkUrl: "https://app.test/uploads/printfiles/s/p.png?sig=a",
        },
        shippingAddress: {
          firstName: "a",
          lastName: "b",
          addressLine1: "c",
          city: "d",
          postCode: "e",
          country: "GB",
        },
      },
    },
  });
}

test("publish failure does not undo submission", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma);

  const result = await submitClaimedItems({
    shop: "s",
    order: { id: "1" },
    records: [record],
    deps: {
      prisma,
      createGelatoOrder: async () => ({ gelatoOrderId: "g1", status: "created", raw: {} }),
      publishPrintFile: async () => {
        throw new Error("write_orders scope missing");
      },
    },
  });

  assert.equal(result.submitted, 1);
  assert.equal(prisma._rows[0].status, FULFILLMENT_STATUS.submitted);
});

test("a submitted order publishes the print file that was sent", async () => {
  const prisma = createFakePrisma();
  const record = await heldRow(prisma);
  const published = [];

  const sent = [];

  await submitClaimedItems({
    shop: "s",
    order: { id: "1" },
    records: [record],
    baseUrl: "https://magikpik.example.com",
    deps: {
      prisma,
      createGelatoOrder: async (payload) => {
        sent.push(payload);
        return { gelatoOrderId: "g1", status: "created", raw: {} };
      },
      publishPrintFile: async (args) => published.push(args),
    },
  });

  // The link shown on the order is the one Gelato was given: freshly signed
  // against the current host, not the one stored at checkout.
  const [{ shopifyOrderId, items }] = published;
  assert.equal(shopifyOrderId, "1");
  assert.equal(items.length, 1);
  assert.equal(items[0].gelatoOrderId, "g1");
  assert.match(
    items[0].printFileUrl,
    /^https:\/\/magikpik\.example\.com\/uploads\/printfiles\/s\/p\.png\?exp=\d+&sig=/,
  );
  assert.equal(items[0].printFileUrl, sent[0].items[0].files[0].url);
});

test("an earlier print file on the order is kept, not overwritten", async () => {
  const admin = fakeAdmin({
    OrderNote: {
      data: {
        order: {
          note: null,
          metafield: {
            value: JSON.stringify(["https://x/a.png?exp=1&sig=old", "https://x/b.png?exp=1"]),
          },
        },
      },
    },
  });

  await publishPrintFile(admin, {
    shopifyOrderId: "1",
    items: [{ printFileUrl: "https://x/b.png?exp=2&sig=new", gelatoOrderId: "g2" }],
  });

  const set = admin.calls.find((call) => call.name === "SetPrintFiles");
  assert.deepEqual(JSON.parse(set.variables.metafields[0].value), [
    "https://x/a.png?exp=1&sig=old",
    "https://x/b.png?exp=2&sig=new",
  ]);
});
