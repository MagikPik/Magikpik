import test from "node:test";
import assert from "node:assert/strict";

const { rememberPrintLayout, savedPrintSettings, withSavedPlacements } = await import(
  "../app/lib/print-layout-store.server.js"
);
const { missingPrintSettings } = await import("../app/lib/print-readiness.js");
const { saveMapping } = await import("../app/lib/mappings.server.js");

/** A product re-created after its print settings were made must not lose them. */
const shop = "shop.myshopify.com";
const gelatoTemplateId = "40739d15-78e8-4f5b-996c-c09eabeaedc9";
const designedAt = "2026-12-29T05:15:56.528Z";

const photo = { type: "image", name: "Image (R)", editable: true, x: 0.3, y: 0.3, width: 0.4, height: 0.5 };
const name = { type: "text", name: "Name", editable: true, x: 0.3, y: 0.6, width: 0.4, height: 0.06 };
const at = (x) => ({ x, y: 0.1, width: 0.3, height: 0.8 });
const placed = [{ ...photo, print: at(0) }, { ...name, print: at(0.4) }];
const background = {
  type: "image", name: "Background", editable: false, print: { ...at(0.2), imageKey: "layers/bg.png", under: true },
};

function fakeDb() {
  const layouts = new Map();
  const mappings = [];

  return {
    mappings,
    printLayout: {
      upsert: async ({ where, create }) => layouts.set(JSON.stringify(where), create),
      findUnique: async ({ where }) => layouts.get(JSON.stringify(where)) || null,
    },
    productMapping: {
      create: async ({ data }) => {
        mappings.push(data);
        return { id: "map_1", ...data };
      },
    },
  };
}

const template = (updatedAt) => async () => ({ raw: { updatedAt } });
const unedited = template("2026-12-27T09:47:24+0000");
const edited = template("2026-12-30T10:00:00+0000");

async function dbWith(layers = placed) {
  const db = fakeDb();
  await rememberPrintLayout(db, {
    shop, gelatoTemplateId, layers, printFileRequirements: "204x100mm", designedAt,
  });
  return db;
}

const find = (db, getTemplate, layers = [photo, name]) =>
  savedPrintSettings({ shop, gelatoTemplateId, layers }, { db, getTemplate });

test("a design unchanged in Gelato gets its print settings back", async () => {
  const found = await find(await dbWith(), unedited);

  assert.equal(found.printFileRequirements, "204x100mm");
  assert.deepEqual(found.layers.map((layer) => layer.print.x), [0, 0.4]);
  assert.equal(missingPrintSettings(found), false);
});

test("a design edited in Gelato since is refused: the old layout could print wrong", async () => {
  assert.equal(await find(await dbWith(), edited), null);
});

test("an edit time Gelato does not give is treated as edited", async () => {
  assert.equal(await find(await dbWith(), template(undefined)), null);
});

test("another shop's settings are never used", async () => {
  const db = await dbWith();
  const found = await savedPrintSettings(
    { shop: "other.myshopify.com", gelatoTemplateId, layers: [photo, name] },
    { db, getTemplate: unedited },
  );

  assert.equal(found, null);
});

test("Gelato being unreachable does not stop a save", async () => {
  const down = async () => {
    throw new Error("timeout");
  };

  assert.equal(await find(await dbWith(), down), null);
});

test("a renamed or missing layer means no settings, not half a design", () => {
  assert.equal(withSavedPlacements([photo, { ...name, name: "Name 1" }], placed), null);
  assert.equal(withSavedPlacements([photo], placed), null);
  assert.equal(withSavedPlacements([], placed), null);
});

test("a picture only the print has comes back with the rest", () => {
  const layers = withSavedPlacements([photo, name], [...placed, background]);

  assert.deepEqual(layers.map((layer) => layer.name), ["Image (R)", "Name", "Background"]);
  assert.equal(layers[2].print.imageKey, "layers/bg.png");
});

test("saving a re-created product stores the settings with it", async () => {
  const db = await dbWith();
  const input = {
    shopifyProductId: "gid://shopify/Product/1", shopifyProductTitle: "Mug", gelatoTemplateId,
    gelatoProductUid: "mug", gelatoVariantId: "v1", gelatoPlaceholderName: "Image (R)", gelatoPrintAreaName: "1",
    gelatoPreviewUrl: "https://cdn.example.com/mug.png", status: "ACTIVE", layers: JSON.stringify([photo, name]),
  };
  const result = await saveMapping(shop, input, {}, {
    db,
    findPrintSettings: (wanted, options) => savedPrintSettings(wanted, { ...options, getTemplate: unedited }),
  });

  assert.equal(result.ok, true, JSON.stringify(result.errors || result.error));
  assert.equal(missingPrintSettings(db.mappings[0]), false);
});

test("the admin warns about a design with no sheet size or an unplaced layer", () => {
  assert.equal(missingPrintSettings({ layers: placed }), true);
  assert.equal(missingPrintSettings({ layers: [placed[0], name], printFileRequirements: "204x100mm" }), true);
  assert.equal(missingPrintSettings({ layers: placed, printFileRequirements: "204x100mm" }), false);
});
