import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

import { normalizeLayer, printPlacedLayer } from "../app/lib/layers.js";

const { artworkSlotLayers, buildTextOverlaySvg, composePrintFile } = await import(
  "../app/lib/print-file.server.js"
);

/**
 * Text set in the design's exact typeface, as outlines.
 *
 * The client cannot deliver a mug that differs from what the customer signed
 * off, so the six Fashion Icon, Rock Star and Superhero designs print their
 * text from the font files themselves (text-outline.server.js), laid out the
 * way Gelato lays it out. Everything else keeps the old SVG text path.
 */

const OUTLINE_TEXT = {
  engine: "outline",
  fontFile: "Montserrat-SemiBold.ttf",
  fontSize: 0.0225,
  align: "left",
  color: "#2c2c2c",
  letterSpacing: 0.03,
  wrap: "words",
  lineHeight: 1,
  content: " \nsurviving Mondays",
};

test("the outline fields survive normalisation, the fixed wording untrimmed", () => {
  const layer = normalizeLayer({
    type: "text",
    name: "Top text (fixed)",
    text: { content: "surviving Mondays" },
    print: { x: 0.36, y: 0.02, width: 0.13, height: 0.17, text: OUTLINE_TEXT },
  });

  assert.deepEqual(layer.print.text, OUTLINE_TEXT);
});

test("unknown fonts, engines and wrap modes are dropped, not kept", () => {
  const layer = normalizeLayer({
    type: "text",
    name: "Name",
    print: {
      x: 0.3,
      text: { engine: "magic", fontFile: "../secret.ttf", wrap: "sideways", letterSpacing: "x" },
    },
  });

  assert.equal(layer.print.text, undefined);
});

test("an image layer can print into extra slots", () => {
  const layer = normalizeLayer({
    type: "image",
    name: "Her superhero.jpeg",
    print: {
      x: -0.04,
      y: -0.07,
      width: 0.4,
      height: 1.14,
      repeat: [{ x: 0.64, y: -0.07, width: 0.4, height: 1.14 }, { nonsense: true }],
    },
  });

  assert.deepEqual(layer.print.repeat, [{ x: 0.64, y: -0.07, width: 0.4, height: 1.14 }]);
});

test("a photo with a repeat slot is printed into both slots", () => {
  const slots = artworkSlotLayers({
    layers: [
      {
        type: "image",
        name: "Her superhero.jpeg",
        editable: true,
        print: { x: 0, y: 0, width: 0.3, height: 1, repeat: [{ x: 0.7, y: 0, width: 0.3, height: 1 }] },
      },
    ],
  });

  assert.deepEqual(
    slots.map((slot) => [slot.x, slot.width]),
    [
      [0, 0.3],
      [0.7, 0.3],
    ],
  );
});

const GEOMETRY = { width: 2409, height: 1181, safeInset: 94.49 };

/** A design as the renderer receives it: layers already at print positions. */
function mapping(text, extra = {}) {
  return {
    layers: [
      {
        type: "text",
        name: "Name",
        editable: true,
        text: { content: "EMMA" },
        print: { x: 0.1, y: 0.1, width: 0.3, height: 0.2, text },
        ...extra,
      },
    ].map((layer) => printPlacedLayer(normalizeLayer(layer))),
  };
}

test("an outline layer is drawn as a path in its colour, not as SVG text", () => {
  const svg = buildTextOverlaySvg(
    mapping({ ...OUTLINE_TEXT, content: undefined }),
    { Name: "JESSICA" },
    GEOMETRY,
  );

  assert.match(svg, /<path [^>]*d="M/);
  assert.match(svg, /fill="#2c2c2c"/);
  assert.doesNotMatch(svg, /<text/);
});

test("fixed wording comes from the print layout, customer wording from the order", () => {
  const fixed = buildTextOverlaySvg(mapping(OUTLINE_TEXT), {}, GEOMETRY);
  const customer = buildTextOverlaySvg(
    mapping({ ...OUTLINE_TEXT, content: undefined }),
    { Name: "JESSICA" },
    GEOMETRY,
  );

  assert.ok(fixed.includes("<path"));
  assert.notEqual(fixed, customer);
});

test("a layer without the outline engine still prints as SVG text", () => {
  const svg = buildTextOverlaySvg(
    mapping({ fontFamily: "'Montserrat', Helvetica, Arial, sans-serif", fontSize: 0.03 }),
    { Name: "JESSICA" },
    GEOMETRY,
  );

  assert.match(svg, /<text/);
});

test("an outline layer whose font is not shipped fails the print file", async () => {
  assert.throws(
    () => buildTextOverlaySvg(mapping({ ...OUTLINE_TEXT, fontFile: "Gone.ttf" }), {}, GEOMETRY),
    /not available/,
  );

  const art = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#888" } })
    .png()
    .toBuffer();

  const result = await composePrintFile(
    {
      shop: "s",
      mapping: { printFileRequirements: "204x100mm", ...mapping({ ...OUTLINE_TEXT, fontFile: "Gone.ttf" }) },
      artworkBuffer: art,
      textValues: {},
    },
    { store: async () => "k", env: { PRINT_FILE_COMPOSITE_TEXT: "true" } },
  );

  // Never the customer's words in some other typeface.
  assert.equal(result.ok, false);
  assert.match(result.error, /not available/);
});
