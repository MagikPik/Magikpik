import test from "node:test";
import assert from "node:assert/strict";

process.env.GELATO_API_KEY = process.env.GELATO_API_KEY || "test-key";
process.env.GELATO_STORE_ID = process.env.GELATO_STORE_ID || "test-store";
process.env.ARTWORK_SIGNING_SECRET =
  process.env.ARTWORK_SIGNING_SECRET || "test-signing-secret";

import { createFakePrisma } from "./helpers/fake-prisma.js";
import { buildLineItemProperties } from "../app/lib/customization-properties.js";

const { processOrderCreated, approveOrderItems, ensurePrintFile } = await import(
  "../app/lib/fulfillment.server.js"
);
const { FULFILLMENT_STATUS } = await import("../app/lib/fulfillment-status.js");

const SHOP = "magiktoon-demo.myshopify.com";
const BASE_URL = "https://app.test";

const MAPPING = {
  id: "map_mug",
  shop: SHOP,
  shopifyProductId: "gid://shopify/Product/1001",
  gelatoProductUid: "mug_product_msz_11-oz_mmat_ceramic-white_cl_4-0",
  gelatoTemplateId: "gt_mug",
  gelatoPrintAreaName: "1",
};

const CUSTOMIZATION = {
  id: "cust_1",
  shop: SHOP,
  productMappingId: MAPPING.id,
  artworkKey: "artwork/s/a.jpg",
  artworkUrl: "https://cdn.example.com/artwork/a.jpg",
  previewUrl: "https://cdn.example.com/preview/a.jpg",
  gelatoProductUid: MAPPING.gelatoProductUid,
  gelatoTemplateId: MAPPING.gelatoTemplateId,
  gelatoPrintAreaName: "1",
  personalizationText: { "Name (top)": "Bob", "Name (bottom)": "Sue" },
  productMapping: MAPPING,
};

const NO_PRINT_AREA = {
  ok: false,
  error: "This design has no print area configured.",
};
const COMPOSED = { ok: true, key: "printfiles/s/p.png", hasBackground: true };

function order(id = 7001) {
  return {
    id,
    name: `#${id}`,
    currency: "GBP",
    email: "buyer@example.com",
    shipping_address: {
      first_name: "Ada",
      last_name: "Lovelace",
      address1: "1 Test Street",
      city: "London",
      zip: "SW1A 1AA",
      country_code: "GB",
    },
    line_items: [
      {
        id: 9101,
        product_id: 1001,
        quantity: 1,
        properties: Object.entries(buildLineItemProperties(CUSTOMIZATION)).map(
          ([name, value]) => ({ name, value }),
        ),
      },
    ],
  };
}

function makeDeps({ orderReviewEnabled, composeResults }) {
  const results = [...composeResults];
  const calls = [];
  const deps = {
    prisma: createFakePrisma({ customizations: [CUSTOMIZATION] }),
    calls,
    composeCalls: 0,
    findMappingForProduct: async () => MAPPING,
    readSettings: async () => ({ orderReviewEnabled }),
    composePrintFile: async () => {
      deps.composeCalls += 1;
      return results.length > 1 ? results.shift() : results[0];
    },
    createGelatoOrder: async (payload) => {
      calls.push(payload);
      return { gelatoOrderId: "gelato-1", status: "created", raw: {} };
    },
  };

  return deps;
}

async function withCompositing(value, fn) {
  const previous = process.env.PRINT_FILE_COMPOSITE;
  if (value === undefined) delete process.env.PRINT_FILE_COMPOSITE;
  else process.env.PRINT_FILE_COMPOSITE = value;

  try {
    await fn();
  } finally {
    if (previous === undefined) delete process.env.PRINT_FILE_COMPOSITE;
    else process.env.PRINT_FILE_COMPOSITE = previous;
  }
}

async function onlyRow(deps) {
  const [row] = await deps.prisma.gelatoOrderItem.findMany({ where: { shop: SHOP } });
  return row;
}

test("holds instead of submitting raw artwork when review is off", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: false, composeResults: [NO_PRINT_AREA] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);

    assert.equal(deps.calls.length, 0);
    const row = await onlyRow(deps);
    assert.equal(row.status, FULFILLMENT_STATUS.pendingReview);
    assert.match(row.lastError, /no print area/);
  });
});

test("sends the composed file, not the artwork", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: false, composeResults: [COMPOSED] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);

    assert.equal(deps.calls.length, 1);
    const url = deps.calls[0].items[0].files[0].url;
    assert.match(url, /printfiles\/s\/p\.png/);
    assert.doesNotMatch(url, /\/artwork\//);
  });
});

test("approve rebuilds a missing print file and sends it", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({
      orderReviewEnabled: true,
      composeResults: [NO_PRINT_AREA, COMPOSED],
    });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);
    await approveOrderItems(
      { shop: SHOP, shopifyOrderId: "7001", baseUrl: BASE_URL },
      deps,
    );

    assert.equal(deps.calls.length, 1);
    assert.match(deps.calls[0].items[0].files[0].url, /printfiles\/s\/p\.png/);
    const row = await onlyRow(deps);
    assert.equal(row.status, FULFILLMENT_STATUS.submitted);
    assert.equal(row.requestPayload.target.printFileKey, "printfiles/s/p.png");
  });
});

test("approve keeps the item in review when rebuild still fails", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [NO_PRINT_AREA] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);
    await approveOrderItems(
      { shop: SHOP, shopifyOrderId: "7001", baseUrl: BASE_URL },
      deps,
    );

    assert.equal(deps.calls.length, 0);
    const row = await onlyRow(deps);
    assert.equal(row.status, FULFILLMENT_STATUS.pendingReview);
    assert.match(row.lastError, /no print area/);
  });
});

test("compositing disabled keeps legacy behaviour", async () => {
  await withCompositing(undefined, async () => {
    const deps = makeDeps({ orderReviewEnabled: false, composeResults: [COMPOSED] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);

    assert.equal(deps.calls.length, 1);
    assert.match(deps.calls[0].items[0].files[0].url, /\/artwork\//);
    assert.equal(deps.composeCalls, 0);
  });
});

test("ensurePrintFile leaves an already-built target alone", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [COMPOSED] });
    const target = { printFileKey: "printfiles/s/old.png", artworkUrl: "https://x/old.png" };

    const result = await ensurePrintFile({
      shop: SHOP,
      record: { customizationId: "cust_1", requestPayload: { target } },
      baseUrl: BASE_URL,
      deps,
    });

    assert.equal(result.ok, true);
    assert.equal(result.target.printFileKey, "printfiles/s/old.png");
    assert.equal(deps.composeCalls, 0);
  });
});

test("ensurePrintFile re-signs an existing print file against the current host", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [COMPOSED] });

    const result = await ensurePrintFile({
      shop: SHOP,
      record: {
        customizationId: "cust_1",
        requestPayload: {
          target: {
            printFileKey: "printfiles/s/old.png",
            artworkUrl: "https://old-host.example.com/uploads/printfiles/s/old.png?exp=1&sig=x",
          },
        },
      },
      baseUrl: "https://magikpik.example.com",
      deps,
    });

    assert.equal(result.ok, true);
    assert.match(
      result.target.artworkUrl,
      /^https:\/\/magikpik\.example\.com\/uploads\/printfiles\/s\/old\.png\?exp=\d+&sig=/,
    );
  });
});

test("ensurePrintFile re-signs a folded card's inside page too", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [COMPOSED] });

    const result = await ensurePrintFile({
      shop: SHOP,
      record: {
        customizationId: "cust_1",
        requestPayload: {
          target: {
            printFileKey: "printfiles/s/old.png",
            insideFileKey: "printfiles/s/inside.png",
            insideUrl: "https://old-host.example.com/uploads/printfiles/s/inside.png?exp=1&sig=x",
          },
        },
      },
      baseUrl: "https://magikpik.example.com",
      deps,
    });

    assert.match(
      result.target.insideUrl,
      /^https:\/\/magikpik\.example\.com\/uploads\/printfiles\/s\/inside\.png\?exp=\d+&sig=/,
    );
  });
});

test("a folded card's order sends the outside as default and the inside page", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({
      orderReviewEnabled: false,
      composeResults: [{ ...COMPOSED, insideKey: "printfiles/s/inside.png" }],
    });

    await processOrderCreated({ shop: SHOP, order: order(7201), baseUrl: BASE_URL }, deps);

    const files = deps.calls[0].items[0].files;
    assert.equal(files.length, 2);
    assert.match(files[0].url, /printfiles\/s\/p\.png/);
    assert.equal(files[1].type, "inside");
    assert.match(files[1].url, /printfiles\/s\/inside\.png/);
  });
});

function twoItemOrder(id = 7101) {
  const base = order(id);
  const second = { ...base.line_items[0], id: 9102 };
  second.properties = Object.entries(
    buildLineItemProperties({ ...CUSTOMIZATION, id: "cust_2" }),
  ).map(([name, value]) => ({ name, value }));
  return { ...base, line_items: [base.line_items[0], second] };
}

test("one held item holds the whole order, so it still becomes one Gelato order", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({
      orderReviewEnabled: false,
      composeResults: [COMPOSED, NO_PRINT_AREA],
    });
    deps.prisma = createFakePrisma({
      customizations: [CUSTOMIZATION, { ...CUSTOMIZATION, id: "cust_2" }],
    });

    await processOrderCreated({ shop: SHOP, order: twoItemOrder(), baseUrl: BASE_URL }, deps);

    assert.equal(deps.calls.length, 0);
    const rows = await deps.prisma.gelatoOrderItem.findMany({ where: { shop: SHOP } });
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.status, FULFILLMENT_STATUS.pendingReview);
      assert.ok(row.lastError);
    }
  });
});

test("a storage error while rebuilding returns the item to review, not stuck", async () => {
  await withCompositing("true", async () => {
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [NO_PRINT_AREA] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);
    deps.composePrintFile = async () => {
      throw new Error("disk full");
    };

    const result = await approveOrderItems(
      { shop: SHOP, shopifyOrderId: "7001", baseUrl: BASE_URL },
      deps,
    );

    assert.equal(result.held, 1);
    const row = await onlyRow(deps);
    assert.equal(row.status, FULFILLMENT_STATUS.pendingReview);
    assert.match(row.lastError, /disk full/);
  });
});

test("retry reports items sent back to review", async () => {
  await withCompositing("true", async () => {
    const { retryOrderItems } = await import("../app/lib/fulfillment.server.js");
    const deps = makeDeps({ orderReviewEnabled: true, composeResults: [NO_PRINT_AREA] });

    await processOrderCreated({ shop: SHOP, order: order(), baseUrl: BASE_URL }, deps);
    await deps.prisma.gelatoOrderItem.updateMany({
      where: { shop: SHOP },
      data: { status: FULFILLMENT_STATUS.failed },
    });

    const result = await retryOrderItems({ shop: SHOP, baseUrl: BASE_URL }, deps);

    assert.equal(result.held, 1);
  });
});

test("describeHeld tells the merchant when items went back to review", async () => {
  const { describeHeld } = await import("../app/lib/fulfillment-status.js");

  assert.equal(describeHeld(0), "");
  assert.equal(
    describeHeld(1),
    " 1 item went back to review: its print file could not be built. The reason is shown on the item.",
  );
  assert.equal(
    describeHeld(2),
    " 2 items went back to review: their print files could not be built. The reason is shown on each item.",
  );
});
