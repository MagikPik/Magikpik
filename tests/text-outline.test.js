import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { loadPrintFont, layoutText, textOutlinePath, PRINT_FONT_FILES } = await import(
  "../app/lib/text-outline.server.js"
);

const golden = JSON.parse(
  fs.readFileSync(new URL("./fixtures/gelato-text-golden.json", import.meta.url), "utf8"),
);

const PT_TO_MM = 25.4 / 72;

function wrapFor(row) {
  return row.wrapping === "fit-one-line" ? "fit-one-line" : "words";
}

// Every text layer the client set in an uploaded font, laid out by us and
// compared with the outline Gelato itself drew for it. Units are mm.
for (const row of golden.layers) {
  test(`matches Gelato: ${row.design} / ${row.layer}`, () => {
    const font = loadPrintFont(row.fontFile);
    const { d } = textOutlinePath(font, row.text, {
      size: row.fontSizePt * PT_TO_MM,
      width: row.width,
      height: row.height,
      align: row.align,
      letterSpacing: row.letterSpacing / 1000,
      lineHeight: row.lineHeight,
      wrap: wrapFor(row),
    });

    const numbers = (d.match(/-?\d+\.?\d*/g) || []).map(Number);
    const xs = numbers.filter((_, i) => i % 2 === 0);
    const ys = numbers.filter((_, i) => i % 2 === 1);
    const ours = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];

    ours.forEach((value, i) => {
      assert.ok(
        Math.abs(value - row.bbox[i]) < 0.02,
        `edge ${i}: ours ${value.toFixed(3)} mm, Gelato ${row.bbox[i]} mm`,
      );
    });
  });
}

test("words wrap at the box width and explicit line breaks are kept", () => {
  const font = loadPrintFont("Montserrat-SemiBold.ttf");
  const { lines } = layoutText(font, " \nsurviving Mondays", {
    size: 12 * PT_TO_MM,
    width: 24.86,
    align: "left",
    wrap: "words",
  });

  assert.deepEqual(
    lines.map((line) => line.text),
    ["", "surviving", "Mondays"],
  );
  // One line step (1.13 em) apart, first baseline 0.879 em down.
  const size = 12 * PT_TO_MM;
  assert.ok(Math.abs(lines[1].baseline - (1.13 * size + 0.879 * size)) < 1e-9);
  assert.ok(Math.abs(lines[2].baseline - lines[1].baseline - 1.13 * size) < 1e-9);
});

test("a name too long for a fit-one-line box shrinks to the box width", () => {
  const font = loadPrintFont("Anton-Regular.ttf");
  const size = 54.0168 * PT_TO_MM;
  const result = layoutText(font, "MAXIMILIANA-ROSE", {
    size,
    width: 52.64,
    height: 21.53,
    align: "center",
    wrap: "fit-one-line",
  });

  assert.equal(result.lines.length, 1);
  assert.ok(result.size < size, "font size was reduced");
  assert.ok(result.lines[0].width <= 52.64 + 1e-6, "the line fits the box");
  assert.ok(Math.abs(result.lines[0].x) < 1e-6, "a line that fills the box starts at its left edge");
});

test("a single word wider than a wrapping box shrinks instead of spilling out", () => {
  // Fashion Icon for Him wraps its Name box, and a long name is one word.
  const font = loadPrintFont("PlayfairDisplaySC-Black.ttf");
  const size = 29 * PT_TO_MM;
  const result = layoutText(font, "MAXIMILIANA-ROSE", {
    size,
    width: 56.57,
    align: "center",
    letterSpacing: 0.02,
    wrap: "words",
  });

  assert.ok(result.size < size);
  assert.ok(result.lines.every((line) => line.width <= 56.57 + 1e-6));
});

test("a short name in a fit-one-line box keeps the design's size", () => {
  const font = loadPrintFont("Anton-Regular.ttf");
  const size = 54.0168 * PT_TO_MM;
  const result = layoutText(font, "EMMA", {
    size,
    width: 52.64,
    height: 21.53,
    align: "center",
    wrap: "fit-one-line",
  });

  assert.equal(result.size, size);
});

test("every face the six designs print in ships with the app", () => {
  for (const file of PRINT_FONT_FILES) {
    assert.ok(loadPrintFont(file), file);
  }
});

test("an unknown or unsafe font file is refused, never substituted", () => {
  assert.throws(() => loadPrintFont("NoSuchFace.ttf"), /not available/);
  assert.throws(() => loadPrintFont("../../package.json"), /not available/);
});

// Gelato's "fit" boxes: the wording wraps, and is set smaller until every line
// sits inside the box, so a long message never runs off the box onto the
// photos or off the mug. Taken from the 3D Cartoon Portrait design, whose
// "Name" box (73.8 x 29.9 mm, 33pt Fredoka One) is too small for its own
// sample wording at full size.
test("a fit box shrinks wrapped wording until it fits the box, centred in its height", () => {
  const font = loadPrintFont("FredokaOne-Regular.ttf");
  const size = 33.13175617396862 * PT_TO_MM;
  const box = { width: 73.8, height: 29.9 };
  const text = "Add name(s) or a message";

  const full = layoutText(font, text, { size, ...box, align: "center", wrap: "words" });
  assert.ok(full.lines.length * 1.13 * size > box.height, "too tall at full size");

  const fit = layoutText(font, text, { size, ...box, align: "center", wrap: "fit" });
  const step = 1.13 * fit.size;
  const used = fit.lines.length * step;

  assert.ok(fit.size < size);
  assert.ok(used <= box.height + 1e-6, "fits the height");
  assert.ok(fit.lines.every((line) => line.width <= box.width + 1e-6), "fits the width");
  // As large as it can be: a little larger would not fit.
  const bigger = layoutText(font, text, { size: fit.size * 1.02, ...box, align: "center", wrap: "words" });
  assert.ok(bigger.lines.length * 1.13 * fit.size * 1.02 > box.height);
  // Centred top to bottom.
  const top = fit.lines[0].baseline - 0.879 * fit.size;
  assert.ok(Math.abs(top - (box.height - used) / 2) < 1e-6);
});

test("wording that already fits a fit box keeps the design's size", () => {
  const font = loadPrintFont("Courgette-Regular.ttf");
  const size = 30 * PT_TO_MM;
  const words = layoutText(font, "Jo", { size, width: 60, height: 40, wrap: "words" });
  const fit = layoutText(font, "Jo", { size, width: 60, height: 40, wrap: "fit" });

  assert.equal(fit.size, size);
  assert.deepEqual(fit.lines.map((l) => l.text), words.lines.map((l) => l.text));
});
