import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

import { resolvePrintGeometry } from "../app/lib/print-geometry.js";

/**
 * Photo slots in the print file.
 *
 * A live order printed a portrait artwork stretched across the landscape mug
 * wrap, so Gelato kept only its middle band. The approved mockup had placed the
 * same artwork into the template's two portrait slots. These tests pin the
 * print file to the slots, and pin the old behaviour wherever the switch or the
 * slots are absent, so no other design changes.
 */

const { artworkSlotLayers, artworkSlotsEnabled, composePrintFile } = await import(
  "../app/lib/print-file.server.js"
);

const RED = { r: 255, g: 0, b: 0, alpha: 1 };

async function solid(colour, width, height) {
  return sharp({ create: { width, height, channels: 4, background: colour } })
    .png()
    .toBuffer();
}

/** A two-slot wrap like the 11oz mug: left and right portraits, text between. */
function wrap(overrides = {}) {
  return {
    id: "map_wrap",
    printFileRequirements: "400x200",
    layers: [
      { name: "Image (L)", type: "image", x: 0, y: 0, width: 0.3, height: 1 },
      { name: "Image (R)", type: "image", x: 0.7, y: 0, width: 0.3, height: 1 },
      { name: "Black logo (fixed)", type: "image", x: 0.4, y: 0.8, width: 0.2, height: 0.1 },
      { name: "Name", type: "text", x: 0.3, y: 0.4, width: 0.4, height: 0.1, text: { content: "" } },
    ],
    ...overrides,
  };
}

function deps(env) {
  return {
    // A tall portrait, like the generated covers.
    read: async (key) => {
      if (key === "art") return solid(RED, 300, 400);
      throw new Error(`no such key: ${key}`);
    },
    store: async () => "printfiles/demo/1.png",
    env,
  };
}

async function compose(mapping, env) {
  let buffer;
  const options = deps(env);
  const store = options.store;
  options.store = async (b, o) => {
    buffer = b;
    return store(b, o);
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
const isWhite = (p) => p.r > 240 && p.g > 240 && p.b > 240;

test("the slot switch is off unless explicitly enabled", () => {
  assert.equal(artworkSlotsEnabled({}), false);
  assert.equal(artworkSlotsEnabled({ PRINT_FILE_SLOTS: "1" }), false);
  assert.equal(artworkSlotsEnabled({ PRINT_FILE_SLOTS: "TRUE" }), true);
});

test("slots are the photo layers the mockup fills, never the design's furniture", () => {
  const names = artworkSlotLayers(
    wrap({
      backgroundPlaceholderName: "Backdrop",
      layers: [
        ...wrap().layers,
        { name: "Barcode", type: "image" },
        { name: "Backdrop", type: "image" },
        { name: "Edge-to-edge background", type: "image" },
        { name: "Uploaded badge", type: "image", imageKey: "badge" },
      ],
    }),
  ).map((layer) => layer.name);

  assert.deepEqual(names.sort(), ["Image (L)", "Image (R)"]);
});

test("switch off: the artwork still covers the whole sheet, exactly as before", async () => {
  const { result, buffer } = await compose(wrap(), {});

  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.artworkSlots, []);
  assert.ok(isRed(await pixel(buffer, 200, 100)), "centre should be artwork");
});

test("switch on but no slot layers: unchanged full-sheet behaviour", async () => {
  const { result, buffer } = await compose(
    wrap({ layers: [{ name: "Name", type: "text", text: { content: "" } }] }),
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
      layers: [{ name: "Image (L)", type: "image", x: -0.2, y: -0.1, width: 0.5, height: 1.3 }],
    }),
    { PRINT_FILE_SLOTS: "true" },
  );

  assert.equal(result.ok, true, result.error);
});
