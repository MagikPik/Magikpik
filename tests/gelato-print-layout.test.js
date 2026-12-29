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

  // Box 73.13, 91.5 and 6.23 mm high; the 11.96 mm high image starts 2.87 mm
  // above it. Gelato shows only the part inside the box, so that is printed.
  assert.ok(near(logo.print.y, (91.5 - 8) / 84, 2e-3));
  assert.ok(near(logo.print.height, 6.2276 / 84, 2e-3));

  const [{ crop, aspect, ...flagged }, ...others] = report.logos;
  assert.deepEqual(others, []);
  assert.deepEqual(flagged, {
    layerName: "MagikPik Logo 2k transparent background.png",
    imageId: "a8b50c42-c756-47f8-9cff-75718714fb8e",
  });
  assert.ok(near(crop.y, 2.86505 / 11.95769));
  assert.ok(near(crop.height, 6.22759 / 11.95769));
  assert.ok(near(aspect, 21.42419 / 6.22759, 1e-3));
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

// Small designs built the way the client's other templates are drawn.
const T = (name, x, y, w, h, extra = {}) => ({
  type: "text", name, x, y, width: w, height: h, r: 0, fill: "#2c2c2c",
  extra: { fontFamily: "Courgette-Regular", fontSize: 30, textAlign: "center", text: name, ...extra },
});
const I = (name, x, y, w, h, more = {}) => ({ type: "image", name, x, y, width: w, height: h, r: 0, imageId: `id-${name}`, ...more });
const L = (type, name, editable = true, more = {}) => ({ type, name, editable, x: 0.1, y: 0.1, width: 0.2, height: 0.2, ...more });

test("Gelato's 'fit' boxes keep fitting, and survive normalisation", () => {
  const { layers, report } = convertGelatoDesign(
    [I("Image (left)", 0, 2, 75, 96), T("Name", 90, 80, 70, 30, { wrapping: "fit" })],
    normalizeLayers([L("image", "Image (left)"), L("text", "Name")]),
  );

  assert.equal(report.ok, true);
  assert.equal(byName(layers, "Name").print.text.wrap, "fit");
  assert.equal(byName(normalizeLayers(layers), "Name").print.text.wrap, "fit");
});

test("names that differ only in capitals are the same layer", () => {
  const { layers, report } = convertGelatoDesign(
    [I("Image", 0, 2, 75, 96), T("Name (Bottom)", 77, 55, 50, 12)],
    normalizeLayers([L("image", "Image"), L("text", "Name (bottom)")]),
  );

  assert.equal(report.ok, true);
  assert.ok(byName(layers, "Name (bottom)").print);
});

test("one renamed text box on each side is paired", () => {
  const { layers, report } = convertGelatoDesign(
    [I("Image", 0, 2, 75, 96), T("Text", 90, 80, 70, 25, { text: "Add names or a message" })],
    normalizeLayers([L("image", "Image"), L("text", "Name", true, { text: { content: "Name" } })]),
  );

  assert.equal(report.ok, true);
  assert.deepEqual(report.matched.find(([, ours]) => ours === "Name"), ["Text", "Name"]);
  assert.ok(byName(layers, "Name").print.text);
});

test("renamed top and bottom names pair by their height on the mug", () => {
  // Watercolour couple: Gelato "Name 1" sits above "Name 2".
  const { layers, report } = convertGelatoDesign(
    [I("Image", 0, 2, 75, 96), T("Name 2", 77, 55.5, 50, 11.6), T("& (fixed)", 77, 44, 48, 12, { text: "&" }), T("Name 1", 77, 30.8, 49, 11.6)],
    normalizeLayers([L("image", "Image"), L("text", "& (fixed)", false), L("text", "Name (Top)"), L("text", "Name (Bottom)")]),
  );

  assert.equal(report.ok, true);
  assert.ok(byName(layers, "Name (Top)").print.y < byName(layers, "Name (Bottom)").print.y);
  assert.ok(near(byName(layers, "Name (Top)").print.y, (30.8 - 8) / 84));
});

test("a background only Gelato has is added for print, under the photos, never on the storefront", () => {
  const app = normalizeLayers([L("image", "Image (L)"), L("image", "Image (R)"), L("image", "Logo", false, { imageKey: "layers/s/logo.png" })]);
  const { layers, report } = convertGelatoDesign(
    [I("Background.png", 70, 2, 64, 96), I("Image (R)", 128, 2, 75, 96), I("Image (L)", 0, 2, 75, 96), I("Logo (fixed)", 91, 90, 22, 8)],
    app,
  );

  assert.equal(report.ok, true);
  assert.deepEqual(report.added, ["Background.png"]);

  const background = byName(layers, "Background.png");
  assert.equal(background.type, "image");
  assert.equal(background.editable, false);
  assert.equal(background.imageKey, "", "nothing for the storefront to draw");
  assert.equal(background.print.under, true);
  assert.ok(near(background.print.x, (70 - 8) / 188));
  assert.ok(report.logos.some((logo) => logo.layerName === "Background.png" && logo.imageId === "id-Background.png"));

  // The design's own layers come first, unchanged, and the logo stays on top.
  assert.deepEqual(layers.slice(0, 3).map((l) => l.name), ["Image (L)", "Image (R)", "Logo"]);
  assert.equal(byName(layers, "Logo").print.under, undefined);
  assert.equal(byName(normalizeLayers(layers), "Background.png").print.under, true);
});

test("a fixed picture Gelato stacks below the photos prints below them", () => {
  const { layers } = convertGelatoDesign(
    [I("Central background (fixed)", 73, 2, 57, 96), I("Image (right)", 128, 2, 75, 96), I("Image (left)", 0, 2, 75, 96), I("Logo (fixed)", 90, 90, 22, 8)],
    normalizeLayers([L("image", "Central background (fixed)", false), L("image", "Image (right)"), L("image", "Image (left)"), L("image", "Logo (fixed)", false)]),
  );

  assert.equal(byName(layers, "Central background (fixed)").print.under, true);
  assert.equal(byName(layers, "Logo (fixed)").print.under, undefined);
});

// Gelato turns a box about its top-left corner; the print turns it about its
// centre. The 3D Cartoon Portrait "Name" (r 270 at 87.0, 86.9, 73.8 x 29.9 mm)
// sits upright in the middle of the mug: centred on (102, 50).
test("a turned box keeps the place Gelato turns it to", () => {
  const m = T("Name", 86.98, 86.93, 73.8, 29.9);
  m.r = 270;
  const { layers } = convertGelatoDesign(
    [I("Image", 0, 2, 75, 96), m],
    normalizeLayers([L("image", "Image"), L("text", "Name")]),
  );
  const p = byName(layers, "Name").print;
  const centre = { x: 8 + (p.x + p.width / 2) * 188, y: 8 + (p.y + p.height / 2) * 84 };

  assert.equal(p.rotation, -90);
  assert.ok(near(centre.x, 86.98 + 29.9 / 2, 1e-6), `x ${centre.x}`);
  assert.ok(near(centre.y, 86.93 - 73.8 / 2, 1e-6), `y ${centre.y}`);
  assert.ok(near(p.width, 73.8 / 188) && near(p.height, 29.9 / 84));
});

test("a quarter turn the other way pivots the same way", () => {
  const m = T("Text", 35, 10.3, 79.2, 29);
  m.r = 90;
  const { layers } = convertGelatoDesign([I("Image", 0, 2, 75, 96), m], normalizeLayers([L("image", "Image"), L("text", "Text")]));
  const p = byName(layers, "Text").print;

  assert.ok(near(8 + (p.x + p.width / 2) * 188, 35 - 29 / 2, 1e-6));
  assert.ok(near(8 + (p.y + p.height / 2) * 84, 10.3 + 79.2 / 2, 1e-6));
});

/** One fixed picture on an otherwise empty design. */
function convertPicture(picture, name = "Laurels (fixed)") {
  const layers = normalizeLayers([{ type: "image", name, editable: false }]);
  const { layers: out, report } = convertGelatoDesign(
    [{ type: "image", name, imageId: "pic", r: 0, ...picture }],
    layers,
    { sheetMm: { width: 204, height: 100 } },
  );

  return { print: out[0].print, logo: report.logos[0] };
}

test("half a wreath prints as half a wreath: the picture is trimmed to its box", () => {
  // The Add Your Own award mug: the right half of a 53.3 mm wide wreath.
  const { print, logo } = convertPicture({
    x: 107.8, y: 26.3, width: 25.4, height: 34.1, px: -26.5, py: -0.9, pw: 53.3, ph: 35.8,
  });

  assert.ok(near(print.x, (107.8 - 8) / 188));
  assert.ok(near(print.width, 25.4 / 188));
  assert.ok(near(logo.crop.x, 26.5 / 53.3));
  assert.ok(near(logo.crop.width, 25.4 / 53.3));
});

test("a background taller than the sheet is trimmed to its box, so it can be drawn", () => {
  const { print, logo } = convertPicture(
    { x: 64.4, y: 2, width: 75.3, height: 96, px: 0, py: -2.4, pw: 75.3, ph: 100.9 },
    "Background.jpeg",
  );

  assert.ok(near(print.y, (2 - 8) / 84));
  assert.ok(near(print.height, 96 / 84));
  assert.ok(near(logo.crop.height, 96 / 100.9));
});

test("a picture that fits its box is not trimmed", () => {
  const { logo } = convertPicture({ x: 10, y: 10, width: 40, height: 20, px: 5, py: 0, pw: 30, ph: 20 });

  assert.equal(logo.crop, undefined);
});
