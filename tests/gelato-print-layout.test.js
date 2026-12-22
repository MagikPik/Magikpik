import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { normalizeLayers } from "../app/lib/layers.js";

const { convertGelatoDesign, gelatoFontFile } = await import(
  "../app/lib/gelato-print-layout.js"
);

/**
 * The print layout read from the client's own Gelato design, so the print file
 * matches it: same boxes, same fonts, same wording. Superhero for Her is the
 * fixture because it has every awkward case — one photo in two slots, a logo
 * whose layer is named differently, and titles that only match by wording.
 */
const fixture = JSON.parse(
  fs.readFileSync(new URL("./fixtures/superhero-her-design.json", import.meta.url), "utf8"),
);

const near = (a, b, tolerance = 1e-4) => Math.abs(a - b) < tolerance;

function convert() {
  return convertGelatoDesign(fixture.media, fixture.layers, { sheetMm: fixture.sheet });
}

function byName(layers, name) {
  return layers.find((layer) => layer.name === name);
}

test("names the fonts Gelato uses by the files we ship", () => {
  assert.equal(gelatoFontFile("custom-17f166ab-3538-4d65-a58e-843aba45f91a"), "Montserrat-SemiBold.ttf");
  assert.equal(gelatoFontFile("custom-99af6641-7dc5-41e4-8d3b-b907a7c75922"), "PlayfairDisplaySC-Black.ttf");
  assert.equal(gelatoFontFile("custom-0473c8c1-30ca-4071-83e2-aa51687d1990"), "Oswald-Variable-client.ttf");
  assert.equal(gelatoFontFile("Bangers-Regular"), "Bangers-Regular.ttf");
  assert.equal(gelatoFontFile("Montserrat-Regular"), "Montserrat-Regular.ttf");
  assert.equal(gelatoFontFile("Comic Sans"), null);
});

test("every layer on both sides is matched, so nothing prints from a guess", () => {
  const { report } = convert();

  assert.deepEqual(report.unmatchedGelato, []);
  assert.deepEqual(report.unmatchedLayers, []);
  assert.deepEqual(report.missingFonts, []);
  assert.equal(report.ok, true);
});

test("the print sheet is the design's page", () => {
  assert.equal(convert().printFileRequirements, "204x100mm");
});

test("the photo prints in both slots, measured from the 8 mm safe inset", () => {
  const photo = byName(convert().layers, "Her superhero.jpeg");

  // Image L: x 0, y 2, 75.33 x 96 mm on a 204 x 100 mm sheet.
  assert.ok(near(photo.print.x, (0 - 8) / 188));
  assert.ok(near(photo.print.y, (2 - 8) / 84));
  assert.ok(near(photo.print.width, 75.3333 / 188, 1e-3));
  assert.ok(near(photo.print.height, 96 / 84));
  // Image R as the repeat.
  assert.equal(photo.print.repeat.length, 1);
  assert.ok(near(photo.print.repeat[0].x, (128.6666 - 8) / 188, 1e-3));
});

test("the logo is placed where Gelato draws its image, and flagged for upload", () => {
  const { layers, report } = convert();
  const logo = byName(layers, "MagikPik Logo 2k transparent background.png");

  // Box 73.13, 91.5; image offset 0, -2.9 and 21.42 x 12.0 mm inside it.
  assert.ok(near(logo.print.y, (91.5 - 2.9 - 8) / 84, 2e-3));
  assert.deepEqual(report.logos, [
    { layerName: "MagikPik Logo 2k transparent background.png", imageId: "a8b50c42-c756-47f8-9cff-75718714fb8e" },
  ]);
});

test("fixed wording keeps Gelato's text, blank first line included", () => {
  const top = byName(convert().layers, "Top text (fixed)");

  assert.equal(top.print.text.content, " \nsurviving Mondays");
  assert.equal(top.print.text.engine, "outline");
  assert.equal(top.print.text.fontFile, "Montserrat-SemiBold.ttf");
  assert.equal(top.print.text.wrap, "words");
  assert.ok(near(top.print.text.fontSize, (12 * 25.4) / 72 / 188));
});

test("a title is matched by its wording when its name differs", () => {
  const title = byName(convert().layers, "Copy of Top text (fixed)");

  assert.equal(title.print.text.content, "Superpower:");
  assert.equal(title.print.text.fontFile, "Bangers-Regular.ttf");
  assert.equal(title.print.text.color, "#784427");
});

test("the customer's name has no fixed wording and shrinks to fit", () => {
  const name = byName(convert().layers, "Name");

  assert.equal(name.print.text.content, undefined);
  assert.equal(name.print.text.wrap, "fit-one-line");
});

test("storefront positions are untouched and the result survives normalisation", () => {
  const { layers } = convert();

  for (const layer of layers) {
    const before = byName(fixture.layers, layer.name);
    assert.deepEqual(
      [layer.x, layer.y, layer.width, layer.height, layer.text?.content],
      [before.x, before.y, before.width, before.height, before.text?.content],
    );
  }

  const normalised = normalizeLayers(layers);
  assert.deepEqual(
    normalised.map((layer) => layer.print),
    layers.map((layer) => layer.print),
  );
});

test("Gelato's 270 degree turn becomes -90, not a clamped 180", () => {
  const media = fixture.media.map((m) => (m.name === "Name" ? { ...m, r: 270 } : m));
  const { layers } = convertGelatoDesign(media, fixture.layers, { sheetMm: fixture.sheet });
  const name = byName(layers, "Name");

  assert.equal(name.print.rotation, -90);
  assert.equal(normalizeLayers([name])[0].print.rotation, -90);
});

test("a design with a layer it cannot place is reported, not written", () => {
  const extra = [...fixture.layers, { type: "text", name: "Mystery", text: { content: "?" } }];
  const { report } = convertGelatoDesign(fixture.media, extra, { sheetMm: fixture.sheet });

  assert.equal(report.ok, false);
  assert.deepEqual(report.unmatchedLayers, ["Mystery"]);
});
