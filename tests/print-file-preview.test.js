import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

const { previewsFromPrintFile, renderPrintFilePreview } = await import(
  "../app/lib/print-file-preview.server.js"
);

/**
 * The storefront preview for designs Gelato cannot draw.
 *
 * Gelato renders nothing when a customer's wording is set in a font the client
 * uploaded (Fashion Icon, Rock Star, Superhero). Those designs print from our
 * own print file, in the exact fonts, so the preview is that same file: what
 * the customer approves is what prints.
 */

const OUTLINE = { engine: "outline", fontFile: "Anton-Regular.ttf", fontSize: 0.05, align: "center", color: "#2c2c2c", wrap: "fit-one-line" };

function design(overrides = {}) {
  return {
    id: "m1",
    printFileRequirements: "204x100mm",
    layers: [
      { type: "image", name: "Photo", editable: true, print: { x: 0, y: 0, width: 0.4, height: 1 } },
      { type: "text", name: "Name", editable: true, print: { x: 0.4, y: 0.4, width: 0.2, height: 0.1, text: OUTLINE } },
      { type: "text", name: "Since (fixed)", editable: false, print: { x: 0.4, y: 0.6, width: 0.2, height: 0.1, text: { ...OUTLINE, content: "SINCE" } } },
    ],
    ...overrides,
  };
}

test("a design whose text is all set in exact fonts previews from its print file", () => {
  assert.equal(previewsFromPrintFile(design()), true);
});

test("any other design keeps Gelato's preview", () => {
  // One text layer still in the old style.
  const mixed = design();
  mixed.layers[1] = { ...mixed.layers[1], print: { x: 0.4, y: 0.4, text: { fontSize: 0.05 } } };
  assert.equal(previewsFromPrintFile(mixed), false);

  // No print area.
  assert.equal(previewsFromPrintFile(design({ printFileRequirements: "" })), false);

  // No text at all: nothing Gelato would fail on.
  assert.equal(previewsFromPrintFile(design({ layers: [design().layers[0]] })), false);

  assert.equal(previewsFromPrintFile(null), false);
});

async function photo() {
  return sharp({ create: { width: 300, height: 600, channels: 3, background: "#7a5" } })
    .jpeg()
    .toBuffer();
}

test("the preview is the print file, built from the same artwork and wording", async () => {
  const calls = [];
  const stored = [];

  const result = await renderPrintFilePreview(
    { shop: "s", mapping: design(), artworkKey: "generated/a.jpg", textValues: { Name: "JESSICA" } },
    {
      compose: async (input, deps) => {
        calls.push(input);
        const file = await sharp({ create: { width: 2409, height: 1181, channels: 3, background: "#fff" } })
          .png()
          .toBuffer();
        await deps.store(file, { mimeType: "image/png" });
        return { ok: true, key: "unused" };
      },
      storePreview: async (buffer, options) => {
        stored.push({ meta: await sharp(buffer).metadata(), options });
        return "previews/s/p.jpg";
      },
    },
  );

  assert.deepEqual(calls[0], {
    shop: "s",
    mapping: design(),
    artworkKey: "generated/a.jpg",
    textValues: { Name: "JESSICA" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.key, "previews/s/p.jpg");
  assert.deepEqual(result.mockups, [{ key: "previews/s/p.jpg", isPrimary: true }]);
  // Smaller than the print, same shape, a web image.
  assert.equal(stored[0].meta.width, 1600);
  assert.equal(stored[0].meta.height, Math.round((1600 * 1181) / 2409));
  assert.equal(stored[0].meta.format, "jpeg");
  assert.equal(stored[0].options.mimeType, "image/jpeg");
});

test("a print file that cannot be built is a failed preview, never a guess", async () => {
  const result = await renderPrintFilePreview(
    { shop: "s", mapping: design(), artworkKey: "generated/a.jpg", textValues: {} },
    {
      compose: async () => ({ ok: false, code: "COMPOSE_FAILED", error: 'Print font "x" is not available.' }),
      storePreview: async () => {
        throw new Error("must not store");
      },
    },
  );

  assert.equal(result.ok, false);
  assert.equal(result.code, "PREVIEW_FAILED");
});

test("end to end with the real compositor: text and photo land on the image", async () => {
  const art = await photo();
  let previewBuffer = null;

  const result = await renderPrintFilePreview(
    { shop: "s", mapping: design(), artworkKey: "generated/a.jpg", textValues: { Name: "JESSICA" } },
    {
      read: async () => art,
      env: { PRINT_FILE_COMPOSITE_TEXT: "true", PRINT_FILE_SLOTS: "true" },
      storePreview: async (buffer) => {
        previewBuffer = buffer;
        return "p.jpg";
      },
    },
  );

  assert.equal(result.ok, true);

  const { data, info } = await sharp(previewBuffer).raw().toBuffer({ resolveWithObject: true });
  const at = (fx, fy) => {
    const i = (Math.round(fy * info.height) * info.width + Math.round(fx * info.width)) * info.channels;
    return [data[i], data[i + 1], data[i + 2]];
  };

  // The photo's green fills the left slot.
  const [r, g] = at(0.15, 0.5);
  assert.ok(g > r + 40, "photo in its slot");

  // Some dark text pixels in the Name box.
  let dark = 0;
  for (let x = 0.45; x < 0.6; x += 0.005) {
    for (let y = 0.44; y < 0.52; y += 0.01) {
      if (at(x, y)[0] < 100) dark += 1;
    }
  }
  assert.ok(dark > 5, "name drawn");
});
