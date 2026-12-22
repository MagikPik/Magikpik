import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

const { previewsFromPrintFile, renderPrintFileMockup, PRINT_PREVIEW_TEMPLATE_ID } = await import(
  "../app/lib/print-file-preview.server.js"
);

/**
 * The storefront preview for designs Gelato cannot draw itself.
 *
 * Gelato renders nothing when a customer's wording is set in a font the client
 * uploaded (Fashion Icon, Rock Star, Superhero). Those designs print from our
 * own print file, in the exact fonts. The preview sends that same file into a
 * plain full-wrap mug template, so Gelato shows it on the mug, in the
 * customer's colour, with nothing left for its fonts to get wrong.
 */

const OUTLINE = { engine: "outline", fontFile: "PlayfairDisplaySC-Black.ttf", fontSize: 0.05, align: "center", color: "#2c2c2c", wrap: "fit-one-line" };

function design(overrides = {}) {
  return {
    id: "m1",
    gelatoTemplateId: "own-template",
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

test("a design whose customer text Gelato can draw keeps Gelato's own preview", () => {
  // Every text exact-font, but the customer's own in a Gelato library font.
  const library = design();
  library.layers[1] = { ...library.layers[1], print: { ...library.layers[1].print, text: { ...OUTLINE, fontFile: "Courgette-Regular.ttf" } } };
  assert.equal(previewsFromPrintFile(library), false);

  // A client-uploaded font on fixed wording only: Gelato draws that itself.
  const fixedOnly = design();
  fixedOnly.layers[1] = library.layers[1];
  fixedOnly.layers[2] = { ...fixedOnly.layers[2], print: { ...fixedOnly.layers[2].print, text: { ...OUTLINE, fontFile: "Montserrat-SemiBold.ttf", content: "SINCE" } } };
  assert.equal(previewsFromPrintFile(fixedOnly), false);

  // The client's uploaded faces are the ones that send it to the plain mug.
  for (const fontFile of ["PlayfairDisplaySC-Black.ttf", "Oswald-Variable-client.ttf", "Montserrat-SemiBold.ttf"]) {
    const uploaded = design();
    uploaded.layers[1] = { ...uploaded.layers[1], print: { ...uploaded.layers[1].print, text: { ...OUTLINE, fontFile } } };
    assert.equal(previewsFromPrintFile(uploaded), true, fontFile);
  }
});

test("any other design keeps Gelato's preview", () => {
  const mixed = design();
  mixed.layers[1] = { ...mixed.layers[1], print: { x: 0.4, y: 0.4, text: { fontSize: 0.05 } } };
  assert.equal(previewsFromPrintFile(mixed), false);
  assert.equal(previewsFromPrintFile(design({ printFileRequirements: "" })), false);
  assert.equal(previewsFromPrintFile(design({ layers: [design().layers[0]] })), false);
  assert.equal(previewsFromPrintFile(null), false);
});

async function fakePrintFile() {
  return sharp({ create: { width: 2409, height: 1181, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .png()
    .toBuffer();
}

test("the print file is drawn on the mug by Gelato's plain full-wrap template, in the chosen colour", async () => {
  const composed = [];
  const stored = [];
  const rendered = [];
  const mockupStore = async () => "unused";

  const result = await renderPrintFileMockup(
    {
      shop: "s.myshopify.com",
      mapping: design(),
      artworkKey: "generated/a.jpg",
      textValues: { Name: "JESSICA" },
      variantTitle: "Ceramic Pink",
      baseUrl: "https://app.example",
      timeoutMs: 1234,
    },
    {
      compose: async (input, deps) => {
        composed.push(input);
        await deps.store(await fakePrintFile(), { mimeType: "image/png" });
        return { ok: true, key: "unused" };
      },
      storeAsset: async (buffer, options) => {
        stored.push({ meta: await sharp(buffer).metadata(), options });
        return "mockups/s_myshopify_com/print.jpg";
      },
      sign: (key, options) => `${options.baseUrl}/signed/${key}`,
      renderMockup: async (input, deps) => {
        rendered.push({ input, deps });
        return { ok: true, key: "m.jpg", mockups: [{ key: "m.jpg", isPrimary: true }] };
      },
      store: mockupStore,
    },
  );

  // The customer's own artwork and wording go into the print file.
  assert.deepEqual(composed[0], {
    shop: "s.myshopify.com",
    mapping: design(),
    artworkKey: "generated/a.jpg",
    textValues: { Name: "JESSICA" },
  });

  // Stored whole, as a web image with no transparency: the full mug wrap.
  assert.equal(stored[0].meta.width, 2409);
  assert.equal(stored[0].meta.height, 1181);
  assert.equal(stored[0].meta.format, "jpeg");
  assert.equal(stored[0].meta.hasAlpha, false);
  assert.equal(stored[0].options.prefix, "mockups/s_myshopify_com");

  // Gelato gets that file on the plain template, never the design's own.
  const { input } = rendered[0];
  assert.equal(input.mapping.gelatoTemplateId, PRINT_PREVIEW_TEMPLATE_ID);
  assert.equal(input.mapping.gelatoPlaceholderName, "Client image");
  assert.equal(input.artworkUrl, "https://app.example/signed/mockups/s_myshopify_com/print.jpg");
  assert.deepEqual(input.textValues, {});
  assert.equal(input.variantTitle, "Ceramic Pink");
  assert.equal(input.timeoutMs, 1234);
  assert.equal(rendered[0].deps.store, mockupStore);

  assert.deepEqual(result, { ok: true, key: "m.jpg", mockups: [{ key: "m.jpg", isPrimary: true }] });
});

test("the plain template can be swapped without a deploy", async () => {
  let templateId = "";

  await renderPrintFileMockup(
    { shop: "s", mapping: design(), artworkKey: "a", baseUrl: "https://app.example" },
    {
      env: { PRINT_PREVIEW_TEMPLATE_ID: "  other-template  " },
      compose: async (input, deps) => {
        await deps.store(await fakePrintFile());
        return { ok: true };
      },
      storeAsset: async () => "k",
      sign: () => "https://app.example/k",
      renderMockup: async ({ mapping }) => {
        templateId = mapping.gelatoTemplateId;
        return { ok: true, key: "m", mockups: [{ key: "m", isPrimary: true }] };
      },
    },
  );

  assert.equal(templateId, "other-template");
});

test("a print file that cannot be built is a failed preview, and Gelato is never asked", async () => {
  const result = await renderPrintFileMockup(
    { shop: "s", mapping: design(), artworkKey: "a", baseUrl: "https://app.example" },
    {
      compose: async () => ({ ok: false, code: "COMPOSE_FAILED", error: 'Print font "x" is not available.' }),
      storeAsset: async () => {
        throw new Error("must not store");
      },
      renderMockup: async () => {
        throw new Error("must not render");
      },
    },
  );

  assert.equal(result.ok, false);
  assert.equal(result.code, "PREVIEW_FAILED");
});

test("end to end with the real compositor: the file sent to Gelato carries the photo and the name", async () => {
  const art = await sharp({ create: { width: 300, height: 600, channels: 3, background: "#7a5" } }).jpeg().toBuffer();
  let sent = null;

  const result = await renderPrintFileMockup(
    { shop: "s", mapping: design(), artworkKey: "generated/a.jpg", textValues: { Name: "JESSICA" }, baseUrl: "https://app.example" },
    {
      read: async () => art,
      env: { PRINT_FILE_COMPOSITE_TEXT: "true", PRINT_FILE_SLOTS: "true" },
      storeAsset: async (buffer) => {
        sent = buffer;
        return "k";
      },
      sign: () => "https://app.example/k",
      renderMockup: async () => ({ ok: true, key: "m", mockups: [{ key: "m", isPrimary: true }] }),
    },
  );

  assert.equal(result.ok, true);

  const { data, info } = await sharp(sent).raw().toBuffer({ resolveWithObject: true });
  const at = (fx, fy) => {
    const i = (Math.round(fy * info.height) * info.width + Math.round(fx * info.width)) * info.channels;
    return [data[i], data[i + 1], data[i + 2]];
  };

  const [r, g] = at(0.15, 0.5);
  assert.ok(g > r + 40, "photo in its slot");

  let dark = 0;
  for (let x = 0.45; x < 0.6; x += 0.005) {
    for (let y = 0.44; y < 0.52; y += 0.01) {
      if (at(x, y)[0] < 100) dark += 1;
    }
  }
  assert.ok(dark > 5, "name drawn");
});
