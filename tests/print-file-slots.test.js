import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

import { resolvePrintGeometry } from "../app/lib/print-geometry.js";
import { normalizeLayer, normalizeLayers, printPlacedLayer } from "../app/lib/layers.js";

/**
 * Photo slots and print positions in the print file.
 *
 * A live order printed a portrait artwork stretched across the landscape mug
 * wrap, so Gelato kept only its middle band. The approved mockup had placed the
 * same artwork into the template's two portrait slots.
 *
 * A layer's own x/y/width/height place it over the PRODUCT PHOTO on the
 * storefront; the print sheet is a different canvas. So the print position is
 * stored separately (`layer.print`) and read only here. These tests pin the
 * print file to it, and pin the old behaviour wherever it is absent, so the
 * storefront and every other design are unchanged.
 */

const {
  artworkSlotLayers,
  artworkSlotsEnabled,
  buildTextOverlaySvg,
  composePrintFile,
} = await import("../app/lib/print-file.server.js");

const RED = { r: 255, g: 0, b: 0, alpha: 1 };
const GREEN = { r: 0, g: 255, b: 0, alpha: 1 };

async function solid(colour, width, height) {
  return sharp({ create: { width, height, channels: 4, background: colour } })
    .png()
    .toBuffer();
}

/** Storefront position: where the upload box sits over the product photo. */
const STOREFRONT = { x: 0.3, y: 0.3, width: 0.4, height: 0.5 };

/** A two-slot wrap like the 11oz mug: left and right portraits, text between. */
function wrap(overrides = {}) {
  return {
    id: "map_wrap",
    printFileRequirements: "400x200",
    layers: [
      { name: "Image (L)", type: "image", ...STOREFRONT, print: { x: 0, y: 0, width: 0.3, height: 1 } },
      { name: "Image (R)", type: "image", ...STOREFRONT, print: { x: 0.7, y: 0, width: 0.3, height: 1 } },
      { name: "Black logo (fixed)", type: "image", x: 0.4, y: 0.8, width: 0.2, height: 0.1 },
      { name: "Name", type: "text", x: 0.3, y: 0.4, width: 0.4, height: 0.1, text: { content: "" } },
    ],
    ...overrides,
  };
}

function deps(env, extraKeys = {}) {
  return {
    // A tall portrait, like the generated covers.
    read: async (key) => {
      if (key === "art") return solid(RED, 300, 400);
      if (extraKeys[key]) return extraKeys[key];
      throw new Error(`no such key: ${key}`);
    },
    store: async () => "printfiles/demo/1.png",
    env,
  };
}

async function compose(mapping, env, extraKeys) {
  let buffer;
  const options = deps(env, extraKeys);
  options.store = async (b) => {
    buffer = b;
    return "printfiles/demo/1.png";
  };

  const result = await composePrintFile(
    { shop: "demo.myshopify.com", mapping, artworkKey: "art" },
    options,
  );

  return { result, buffer };
}

async function pixel(buffer, x, y) {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;

  return { r: data[i], g: data[i + 1], b: data[i + 2] };
}

const isRed = (p) => p.r > 200 && p.g < 60 && p.b < 60;
const isGreen = (p) => p.g > 200 && p.r < 60 && p.b < 60;
const isWhite = (p) => p.r > 240 && p.g > 240 && p.b > 240;

// ------------------------------------------------------------- layer model

test("a print position is kept on the layer, beside the storefront one", () => {
  const layer = normalizeLayer({
    name: "Image (L)",
    type: "image",
    ...STOREFRONT,
    print: { x: -0.04, y: -0.07, width: 0.39, height: 1.17 },
  });

  assert.equal(layer.x, 0.3, "storefront x untouched");
  assert.equal(layer.width, 0.4, "storefront width untouched");
  assert.deepEqual(layer.print, { x: -0.04, y: -0.07, width: 0.39, height: 1.17 });
});

test("a layer without a print position is exactly what it was before", () => {
  const before = normalizeLayer({ name: "Image (L)", type: "image", ...STOREFRONT });

  assert.equal("print" in before, false);
  assert.equal(printPlacedLayer(before), before);
});

test("a print position survives being normalized again, as every admin save does", () => {
  const once = normalizeLayers(wrap().layers);
  const twice = normalizeLayers(JSON.parse(JSON.stringify(once)));

  assert.deepEqual(twice.find((l) => l.name === "Image (R)").print, {
    x: 0.7,
    y: 0,
    width: 0.3,
    height: 1,
  });
});

test("unusable print values are bounded or dropped, never stored raw", () => {
  const layer = normalizeLayer({
    name: "Name",
    type: "text",
    print: {
      x: 99,
      text: { fontFamily: "Comic Sans", fontSize: 0.03, align: "sideways", color: "red" },
    },
  });

  assert.equal(layer.print.x, 1.5);
  assert.deepEqual(layer.print.text, { fontSize: 0.03 });
  assert.equal(normalizeLayer({ name: "A", type: "image", print: "junk" }).print, undefined);
  assert.equal(normalizeLayer({ name: "A", type: "image", print: {} }).print, undefined);
});

test("print text styling overrides only the fields it names", () => {
  const placed = printPlacedLayer(
    normalizeLayer({
      name: "Name",
      type: "text",
      text: { content: "KEITE", fontSize: 0.04, color: "#ff0000" },
      print: { text: { fontSize: 0.06, weight: "bold" } },
    }),
  );

  assert.equal(placed.text.content, "KEITE");
  assert.equal(placed.text.fontSize, 0.06);
  assert.equal(placed.text.weight, "bold");
  assert.equal(placed.text.color, "#ff0000");
});

test("the storefront never receives the print position", async () => {
  const source = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../app/lib/mappings.server.js", import.meta.url), "utf8"),
  );

  assert.match(source, /const \{ imageKey, print, \.\.\.rest \} = layer;/);
});

// ------------------------------------------------------------------ slots

test("the slot switch is off unless explicitly enabled", () => {
  assert.equal(artworkSlotsEnabled({}), false);
  assert.equal(artworkSlotsEnabled({ PRINT_FILE_SLOTS: "1" }), false);
  assert.equal(artworkSlotsEnabled({ PRINT_FILE_SLOTS: "TRUE" }), true);
});

test("slots are the photo layers the mockup fills, never the design's furniture", () => {
  const box = { print: { x: 0, y: 0, width: 0.2, height: 0.2 } };
  const names = artworkSlotLayers(
    wrap({
      backgroundPlaceholderName: "Backdrop",
      layers: [
        ...wrap().layers,
        { name: "Barcode", type: "image", ...box },
        { name: "Backdrop", type: "image", ...box },
        { name: "Edge-to-edge background", type: "image", ...box },
        { name: "Uploaded badge", type: "image", imageKey: "badge", ...box },
      ],
    }),
  ).map((layer) => layer.name);

  assert.deepEqual(names.sort(), ["Image (L)", "Image (R)"]);
});

test("a photo slot with only a storefront position is not a print slot", () => {
  // The storefront position is where the upload box sits over the product
  // photo. Printing from it would put the artwork somewhere no one chose.
  const slots = artworkSlotLayers(
    wrap({ layers: [{ name: "Image (L)", type: "image", ...STOREFRONT }] }),
  );

  assert.deepEqual(slots, []);
});

test("slots come back at their print position, not their storefront one", () => {
  const [left] = artworkSlotLayers(wrap());

  assert.equal(left.x, 0);
  assert.equal(left.width, 0.3);
  assert.equal(left.height, 1);
});

test("switch off: the artwork still covers the whole sheet, exactly as before", async () => {
  const { result, buffer } = await compose(wrap(), {});

  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.artworkSlots, []);
  assert.ok(isRed(await pixel(buffer, 200, 100)), "centre should be artwork");
});

test("switch on but no print positions: unchanged full-sheet behaviour", async () => {
  const { result, buffer } = await compose(
    wrap({ layers: [{ name: "Image (L)", type: "image", ...STOREFRONT }] }),
    { PRINT_FILE_SLOTS: "true" },
  );

  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.artworkSlots, []);
  assert.ok(isRed(await pixel(buffer, 200, 100)));
});

test("switch on: the artwork lands in each slot and nowhere else", async () => {
  const mapping = wrap();
  const { safeInset, width, height } = resolvePrintGeometry(mapping);
  const boxWidth = width - safeInset * 2;
  const { result, buffer } = await compose(mapping, { PRINT_FILE_SLOTS: "true" });

  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.artworkSlots.sort(), ["Image (L)", "Image (R)"]);

  const leftCentre = Math.round(safeInset + 0.15 * boxWidth);
  const rightCentre = Math.round(safeInset + 0.85 * boxWidth);

  assert.ok(isRed(await pixel(buffer, leftCentre, Math.round(height / 2))), "left slot");
  assert.ok(isRed(await pixel(buffer, rightCentre, Math.round(height / 2))), "right slot");
  assert.ok(isWhite(await pixel(buffer, Math.round(width / 2), Math.round(height / 2))), "middle stays clear");
});

test("a fixed image layer prints at its print position", async () => {
  const mapping = wrap({
    // Large enough that the 8 mm safe inset leaves a real box to draw into.
    printFileRequirements: "204x100mm",
    layers: [
      ...wrap().layers.filter((l) => !/logo/i.test(l.name)),
      {
        name: "Black logo (fixed)",
        type: "image",
        imageKey: "logo",
        // Storefront: top-left. Print: bottom-centre.
        x: 0, y: 0, width: 0.1, height: 0.1,
        print: { x: 0.45, y: 0.8, width: 0.1, height: 0.1 },
      },
    ],
  });
  const { safeInset, width } = resolvePrintGeometry(mapping);
  const box = width - safeInset * 2;
  const geometry = resolvePrintGeometry(mapping);
  const boxH = geometry.height - safeInset * 2;
  const { result, buffer } = await compose(
    mapping,
    { PRINT_FILE_SLOTS: "true" },
    { logo: await solid(GREEN, 50, 50) },
  );

  assert.equal(result.ok, true, result.error);
  assert.ok(
    isGreen(await pixel(buffer, Math.round(safeInset + 0.5 * box), Math.round(safeInset + 0.85 * boxH))),
    "logo at its print position",
  );
});

test("text is drawn at its print position and in its print styling", () => {
  const mapping = {
    layers: [
      {
        name: "Name",
        type: "text",
        x: 0.1, y: 0.1, width: 0.2, height: 0.1,
        text: { content: "", fontSize: 0.04, align: "left" },
        print: { x: 0.5, y: 0.5, width: 0.2, text: { fontSize: 0.08, align: "center", weight: "bold" } },
      },
    ],
  };
  const geometry = { width: 1000, height: 500, safeInset: 0 };

  // What composePrintFile passes in: layers moved to print positions.
  const printSvg = buildTextOverlaySvg(
    { layers: normalizeLayers(mapping.layers).map(printPlacedLayer) },
    { Name: "KEITE" },
    geometry,
  );

  assert.match(printSvg, /font-size="80"/);
  assert.match(printSvg, /font-weight="bold"/);
  assert.match(printSvg, /text-anchor="middle"/);
  assert.match(printSvg, /x="600\.00"/); // 0.5 + 0.2 / 2 of 1000
});

test("a filled slot is not reported as missing artwork", async () => {
  const { result } = await compose(wrap(), { PRINT_FILE_SLOTS: "true" });

  assert.equal(result.unsuppliedLayers.includes("Image (R)"), false);
  assert.equal(result.unsuppliedLayers.includes("Image (L)"), false);
  // The logo has no artwork uploaded, and must still be reported.
  assert.ok(result.unsuppliedLayers.some((name) => /logo/i.test(name)));
});

test("a slot drawn past the sheet edge is clipped, not an error", async () => {
  const { result } = await compose(
    wrap({
      layers: [
        { name: "Image (L)", type: "image", ...STOREFRONT, print: { x: -0.2, y: -0.1, width: 0.5, height: 1.3 } },
      ],
    }),
    { PRINT_FILE_SLOTS: "true" },
  );

  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.artworkSlots, ["Image (L)"]);
});

// ------------------------------------------------------- print-only artwork

test("print-only artwork is kept on the print position, not the layer", () => {
  const layer = normalizeLayer({
    name: "Laurels (fixed)",
    type: "image",
    print: { x: 0.3, y: 0.2, width: 0.1, height: 0.3, imageKey: "  printart/laurel.png " },
  });

  assert.equal(layer.imageKey, "", "the storefront still sees no artwork");
  assert.equal(layer.print.imageKey, "printart/laurel.png");
  assert.equal(printPlacedLayer(layer).imageKey, "printart/laurel.png");
});

test("a text layer cannot carry print-only artwork", () => {
  const layer = normalizeLayer({ name: "Name", type: "text", print: { x: 0.1, imageKey: "x.png" } });

  assert.equal(layer.print.imageKey, undefined);
});

test("print-only artwork is drawn at its print position and counted as supplied", async () => {
  const mapping = wrap({
    printFileRequirements: "204x100mm",
    layers: [
      ...wrap().layers.filter((l) => !/logo/i.test(l.name)),
      {
        name: "Black logo (fixed)",
        type: "image",
        // No storefront artwork at all: the customer page is unchanged.
        x: 0.4, y: 0.8, width: 0.2, height: 0.1,
        print: { x: 0.45, y: 0.8, width: 0.1, height: 0.1, imageKey: "printart/logo.png" },
      },
    ],
  });
  const geometry = resolvePrintGeometry(mapping);
  const bw = geometry.width - geometry.safeInset * 2;
  const bh = geometry.height - geometry.safeInset * 2;
  const { result, buffer } = await compose(
    mapping,
    { PRINT_FILE_SLOTS: "true" },
    { "printart/logo.png": await solid(GREEN, 50, 50) },
  );

  assert.equal(result.ok, true, result.error);
  assert.equal(result.fixedLayers, 1);
  assert.deepEqual(result.unsuppliedLayers, []);
  assert.ok(
    isGreen(await pixel(buffer, Math.round(geometry.safeInset + 0.5 * bw), Math.round(geometry.safeInset + 0.85 * bh))),
  );
});

test("a layer with print-only artwork is never treated as a photo slot", () => {
  const slots = artworkSlotLayers(
    wrap({
      layers: [
        { name: "Sticker", type: "image", print: { x: 0, y: 0, width: 0.2, height: 0.2, imageKey: "s.png" } },
      ],
    }),
  );

  assert.deepEqual(slots, []);
});

test("the storefront payload still strips print-only artwork with the rest of `print`", async () => {
  const { normalizeLayers: n } = await import("../app/lib/layers.js");
  const [layer] = n([{ name: "Logo (fixed)", type: "image", print: { imageKey: "k.png", x: 0, y: 0, width: 0.1, height: 0.1 } }]);
  // eslint-disable-next-line no-unused-vars
  const { imageKey, print, ...rest } = layer; // what mappings.server.js sends

  assert.equal(JSON.stringify(rest).includes("k.png"), false);
});
