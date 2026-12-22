import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

const { composePrintFile } = await import("../app/lib/print-file.server.js");

/**
 * Gelato stacks a design's pictures bottom to top. A background drawn below
 * the photo slots (the Impressionist and Renaissance mugs) must print below
 * them too: drawn on top it covers the edges of the customer's photos.
 */

const solid = (color, width = 200, height = 200) =>
  sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();

async function compose(backgroundPrint) {
  const files = { "bg.png": await solid("#ff0000"), "art.png": await solid("#00ff00") };
  let out = null;

  const result = await composePrintFile(
    {
      shop: "s",
      artworkKey: "art.png",
      textValues: {},
      mapping: {
        printFileRequirements: "204x100mm",
        layers: [
          // Photo slot on the left half of the safe box.
          { type: "image", name: "Image (left)", editable: true, print: { x: 0, y: 0, width: 0.5, height: 1 } },
          // Background across the middle, overlapping the photo's right edge.
          { type: "image", name: "Background.png", editable: false, print: { x: 0.4, y: 0, width: 0.3, height: 1, imageKey: "bg.png", ...backgroundPrint } },
        ],
      },
    },
    {
      read: async (key) => files[key],
      store: async (buffer) => {
        out = buffer;
        return "k";
      },
      env: { PRINT_FILE_SLOTS: "true" },
    },
  );

  assert.equal(result.ok, true, result.error);

  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  // A point inside both: 45% across the safe box, mid height.
  const inset = (8 / 204) * info.width;
  const x = Math.round(inset + 0.45 * (info.width - 2 * inset));
  const i = (Math.round(info.height / 2) * info.width + x) * info.channels;

  return [data[i], data[i + 1], data[i + 2]];
}

test("a picture marked under prints beneath the customer's photo", async () => {
  const [r, g] = await compose({ under: true });
  assert.ok(g > 200 && r < 50, `photo on top, got ${r},${g}`);
});

test("a fixed picture without the mark still prints over the photo, as before", async () => {
  const [r, g] = await compose({});
  assert.ok(r > 200 && g < 50, `picture on top, got ${r},${g}`);
});
