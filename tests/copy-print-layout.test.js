import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

const { copyPrintLayout, photoSizeDifferences, productFamily, rankSources, suggestPairs } = await import(
  "../app/lib/copy-print-layout.js"
);
const { isDesignPicture, listPrintLayoutSources, previewPrintLayout } = await import(
  "../app/lib/print-layout-preview.server.js"
);
const { missingPrintSettings } = await import("../app/lib/print-readiness.js");
const { saveMapping } = await import("../app/lib/mappings.server.js");

const shop = "shop.myshopify.com";
const REQ = "204x100mm";
const MUG = "mug_product_msz_11-oz_mmat_ceramic-pink_cl_4-0";
const at = (x, width = 0.25) => ({ x, y: 0, width, height: 1 });
const outline = (extra = {}) => ({ engine: "outline", fontFile: "Bangers-Regular.ttf", fontSize: 0.03, align: "center", color: "#111111", ...extra });
const image = (name, extra = {}) => ({ type: "image", name, editable: true, ...extra });
const text = (name, content, extra = {}) => ({ type: "text", name, editable: true, text: { content }, ...extra });

const source = {
  id: "dad",
  title: "World's Best Dad Mug",
  gelatoProductUid: MUG,
  printFileRequirements: REQ,
  layers: [
    image("Image (L)", { print: at(0) }),
    image("Image (R)", { print: at(0.75) }),
    image("Logo (fixed)", { editable: false, print: { ...at(0.4, 0.1), imageKey: "layers/shop_myshopify_com/logo.png" } }),
    text("Name", "Name", { print: { ...at(0.3, 0.4), height: 0.2, text: outline() } }),
    text("Title (fixed)", "World's Best Dad", { editable: false, print: { ...at(0.3, 0.4), y: 0.3, height: 0.2, text: outline({ content: "\nWorld's Best Dad" }) } }),
  ],
};
const fresh = () => [
  image("Client image (right)"),
  image("Client image (left)"),
  image("Black logo (fixed)", { editable: false }),
  text("Name", "Name"),
  text("Heading (fixed)", "World's Best Uncle", { editable: false }),
];
const copy = (layers = fresh(), from = source) => copyPrintLayout({ layers, source: from, pairs: suggestPairs(layers, from.layers) });
const find = (result, name) => result.layers.find((layer) => layer.name === name);

test("layers named differently still find their place, left to left and right to right", () => {
  const pairs = suggestPairs(fresh(), source.layers);

  assert.equal(pairs["Client image (left)"], "Image (L)");
  assert.equal(pairs["Client image (right)"], "Image (R)");
  assert.equal(pairs["Black logo (fixed)"], "Logo (fixed)");
  assert.equal(pairs["Heading (fixed)"], "Title (fixed)");
});

test("the new design prints its own fixed wording, never the source's", () => {
  const result = copy();

  assert.deepEqual(result.unplaced, []);
  assert.equal(find(result, "Heading (fixed)").print.text.content, undefined);
  assert.equal(find(result, "Heading (fixed)").text.content, "World's Best Uncle");
  assert.equal(missingPrintSettings(result), false);
});

test("the same wording keeps the blank lines that set its height", () => {
  const layers = fresh();
  layers[4].text.content = "World's Best Dad";

  assert.equal(find(copy(layers), "Heading (fixed)").print.text.content, "\nWorld's Best Dad");
});

test("a part with no counterpart is reported, not guessed", () => {
  const result = copy([...fresh(), text("Year", "Year"), text("Town", "Town")]);

  assert.deepEqual(result.unplaced.sort(), ["Town", "Year"]);
  assert.equal(missingPrintSettings(result), true);
});

test("a background never takes a logo's place, nor a left photo a right one", () => {
  assert.equal(suggestPairs([image("Background", { editable: false })], [source.layers[2]]).Background, "");
  assert.equal(suggestPairs([image("Image (left)")], [source.layers[1]])["Image (left)"], "");
});

test("a pairing between different kinds of layer is refused", () => {
  const result = copyPrintLayout({ layers: [text("Name", "Name")], source, pairs: { Name: "Image (L)" } });

  assert.deepEqual(result.unplaced, ["Name"]);
});

test("the source's pictures are named; a picture of the design's own is kept", () => {
  assert.deepEqual(copy().pictures, ["Black logo (fixed)"]);

  const layers = fresh();
  layers[2].imageKey = "layers/shop_myshopify_com/own.png";
  const result = copy(layers);
  assert.deepEqual(result.pictures, []);
  assert.equal(find(result, "Black logo (fixed)").print.imageKey, undefined);
});

test("the storefront side of every layer stays as it was", () => {
  const strip = (layers) => layers.map(({ print, ...rest }) => rest).sort((a, b) => a.name.localeCompare(b.name)); // eslint-disable-line no-unused-vars
  const before = copyPrintLayout({ layers: fresh(), source: {}, pairs: {} }).layers;

  assert.deepEqual(strip(copy().layers), strip(before));
});

test("a photo box that is not Gelato's size is reported", () => {
  const { layers } = copy();
  const sized = (width) => [{ name: "Client image (left)", width, height: 84 }];

  assert.deepEqual(photoSizeDifferences(layers, sized(47), REQ), []);
  assert.deepEqual(photoSizeDifferences(layers, sized(75), REQ), [
    { name: "Client image (left)", gelato: "75 x 84 mm", print: "47 x 84 mm" },
  ]);
});

test("only designs on the same product are offered, whatever the colour", () => {
  const cards = { ...source, id: "card", gelatoProductUid: "pack_of_folded_cards_a6" };
  const partial = { ...source, id: "partial", title: "A mug", layers: source.layers.slice(0, 2) };
  const uid = MUG.replace("pink", "black");
  const ranked = rankSources({ layers: fresh(), placeholders: [], gelatoProductUid: uid }, [partial, cards, source]);

  assert.deepEqual(ranked.map((r) => [r.source.id, r.fits]), [["dad", true], ["partial", false]]);
  assert.equal(productFamily(uid), productFamily(MUG));
  assert.deepEqual(rankSources({ layers: fresh(), gelatoProductUid: "" }, [source]), []);
});

test("designs without print settings cannot be copied from", async () => {
  const rows = [source, { ...source, id: "bare", layers: fresh() }].map((s) => ({ ...s, shopifyProductTitle: s.title }));
  let where;
  const db = { productMapping: { findMany: async (query) => { where = query.where; return rows; } } };
  const list = await listPrintLayoutSources(shop, { db, missing: missingPrintSettings });

  assert.deepEqual(list.map((s) => s.id), ["dad"]);
  assert.equal(where.shop, shop);
});

const logo = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#ff0000" } }).png().toBuffer();
const env = { PRINT_FILE_COMPOSITE: "true", PRINT_FILE_COMPOSITE_TEXT: "true", PRINT_FILE_SLOTS: "true" };
const draw = (layers, read = async () => logo) =>
  previewPrintLayout({ shop, layers, printFileRequirements: REQ, aspectRatio: "3:4" }, { read, env });

test("the preview is the real print file, sample photo in place", async () => {
  const result = await draw(copy().layers);
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);

  const { data, info } = await sharp(Buffer.from(result.image.split(",")[1], "base64")).raw().toBuffer({ resolveWithObject: true });
  assert.ok(Math.abs(info.width / info.height - 2.04) < 0.01);
  const pixel = (x, y) => { const i = (Math.round(y * info.height) * info.width + Math.round(x * info.width)) * info.channels; return [...data.subarray(i, i + 3)]; };
  assert.ok(pixel(0.06, 0.12)[2] > pixel(0.06, 0.12)[0] + 30, "photo in the left box");
  assert.ok(pixel(0.455, 0.5)[0] > 200 && pixel(0.455, 0.5)[1] < 80, "logo in its box");
});

test("the preview opens only pictures of this shop's designs", async () => {
  const opened = [];
  const layers = copy().layers;
  layers.find((l) => /logo/i.test(l.name)).print.imageKey = "uploads/customer.png";
  const result = await draw(layers, async (key) => { opened.push(key); return logo; });

  assert.deepEqual(opened, []);
  assert.equal(result.missing.length, 1);
  assert.equal(isDesignPicture(shop, "layers/shop_myshopify_com/../other/a.png"), false);
  assert.equal(isDesignPicture(shop, "layers/other_myshopify_com/a.png"), false);
  assert.equal(isDesignPicture(shop, "layers/shop_myshopify_com/a.png"), true);
});

test("a design with no print size gives a reason, not a picture", async () => {
  const result = await previewPrintLayout({ shop, layers: fresh(), printFileRequirements: "" }, { env });

  assert.equal(result.ok, false);
  assert.match(result.error, /print area/);
});

const input = (layers) => ({
  shopifyProductId: "gid://shopify/Product/1", shopifyProductTitle: "Uncle mug", gelatoProductUid: MUG,
  gelatoTemplateId: "40739d15-78e8-4f5b-996c-c09eabeaedc9", gelatoPlaceholderName: "Client image (left)", gelatoPrintAreaName: "1",
  gelatoPreviewUrl: "https://example.com/p.png", printFileRequirements: REQ, layers: JSON.stringify(layers), status: "DRAFT",
});
const db = { productMapping: { create: async ({ data }) => ({ id: "m1", ...data }) } };
const save = (layers, layoutCopied, keep) =>
  saveMapping(shop, input(layers), { layoutCopied }, { db, findPrintSettings: async () => null, keepPrintSettings: keep });

test("a copied layout is kept for the Gelato design; an ordinary save keeps nothing", async () => {
  const kept = [];
  const keep = async (_, row) => kept.push(row);

  assert.equal((await save(copy().layers, false, keep)).ok, true);
  assert.equal((await save(fresh(), true, keep)).ok, true);
  assert.equal(kept.length, 0);

  const saved = await save(copy().layers, true, keep);
  assert.equal(saved.ok, true);
  assert.equal(missingPrintSettings(saved.mapping), false);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].printFileRequirements, REQ);
});

test("a design still saves when its layout could not be kept", async () => {
  const saved = await save(copy().layers, true, async () => { throw new Error("database busy"); });

  assert.equal(saved.ok, true);
});
