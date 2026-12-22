/**
 * Text drawn as outlines, laid out exactly the way Gelato lays it out.
 *
 * WHY
 * ---
 * The client sells what the customer approved, so the print must show the
 * design's own typeface, not a near match. The SVG text renderer (librsvg) picks
 * faces through fontconfig, which substitutes silently and does not work at all
 * on some hosts (see fonts.server.js). Drawing each glyph's outline from the
 * font file itself removes that guesswork: the file named is the file drawn.
 *
 * HOW GELATO LAYS OUT TEXT (measured, not documented)
 * ----------------------------------------------------
 * Gelato stores its own outline of the sample text for every layer set in an
 * uploaded font. Comparing ours with those outlines over 49 layers, in three
 * typefaces, matched to within 0.006 mm with these rules:
 *
 *   - size in mm is the point size x 25.4 / 72;
 *   - each line is 1.13 em tall (x the layer's lineHeight), whatever the font;
 *   - a line's baseline sits 0.879 em below that line's top;
 *   - lines wrap at spaces to the box width; "\n" always breaks;
 *   - alignment uses the line's advance width with kerning, plus letter
 *     spacing between glyphs but not after the last one.
 *
 * "fit-one-line" boxes never wrap; a line wider than the box is drawn smaller
 * until it fits, centred in the box's height. In a wrapping box a single word
 * wider than the box is likewise drawn smaller, rather than spill out of it.
 * "fit" boxes wrap, and are set smaller until every line fits the box's
 * height too, centred top to bottom.
 *
 * All lengths here are in one caller-chosen unit (mm in tests, px in print).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import opentype from "opentype.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Separate from assets/fonts on purpose: fontconfig never sees these. */
export const PRINT_FONT_DIR = path.resolve(HERE, "..", "..", "assets", "print-fonts");

/** The faces the print designs are set in. A design may name only these. */
export const PRINT_FONT_FILES = Object.freeze([
  "Anton-Regular.ttf",
  "Bangers-Regular.ttf",
  "Cinzel-Black.ttf",
  "Cinzel-Bold.ttf",
  "Courgette-Regular.ttf",
  "FredokaOne-Regular.ttf",
  "LuckiestGuy-Regular.ttf",
  "Montserrat-Regular.ttf",
  "Montserrat-SemiBold.ttf",
  "Oswald-Regular.ttf",
  "Oswald-Variable-client.ttf",
  "PlayfairDisplay-Italic.ttf",
  "PlayfairDisplaySC-Black.ttf",
]);

export const LINE_STEP_EM = 1.13;
export const BASELINE_EM = 0.879;

const cache = new Map();

/**
 * Load one of the shipped print faces.
 *
 * Throws for anything else. A missing face must stop the print file, because
 * the only alternative is printing the customer's words in another typeface.
 */
export function loadPrintFont(file) {
  const name = String(file || "");

  if (!PRINT_FONT_FILES.includes(name)) {
    throw new Error(`Print font "${name}" is not available.`);
  }

  if (!cache.has(name)) {
    const buffer = fs.readFileSync(path.join(PRINT_FONT_DIR, name));
    cache.set(
      name,
      opentype.parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)),
    );
  }

  return cache.get(name);
}

/** Advance width of one line: kerning, and spacing between glyphs only. */
function lineWidth(font, text, size, letterSpacing) {
  if (!text) return 0;

  const glyphs = font.stringToGlyphs(text).length;
  const spaced = font.getAdvanceWidth(text, size, { letterSpacing });

  // opentype adds the spacing after every glyph; Gelato does not after the last.
  return glyphs > 0 ? spaced - letterSpacing * size : spaced;
}

function wrapParagraph(font, paragraph, size, width, letterSpacing) {
  const lines = [];
  let line = "";

  for (const word of paragraph.split(" ")) {
    const candidate = line === "" ? word : `${line} ${word}`;

    if (line !== "" && lineWidth(font, candidate, size, letterSpacing) > width + 1e-6) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  lines.push(line);

  return lines;
}

/**
 * Where each line of a text box goes.
 *
 * @param {object} font  an opentype.js font
 * @param {string} text
 * @param {{ size: number, width: number, height?: number, align?: string,
 *           letterSpacing?: number, lineHeight?: number,
 *           wrap?: "words" | "fit" | "fit-one-line" }} options
 *   size and width in the caller's unit; letterSpacing in em.
 * @returns {{ size: number, lines: { text: string, x: number,
 *             baseline: number, width: number }[] }}
 *   x and baseline relative to the box's top-left corner.
 */
export function layoutText(font, text, options) {
  const {
    width,
    height,
    align = "left",
    letterSpacing = 0,
    lineHeight = 1,
    wrap = "words",
  } = options;
  let size = options.size;

  const paragraphs = String(text ?? "").split(/\r?\n/);
  let texts;
  let offsetY = 0;

  if (wrap === "fit-one-line") {
    texts = paragraphs;

    const widest = Math.max(...texts.map((line) => lineWidth(font, line, size, letterSpacing)));

    if (widest > width && widest > 0) {
      const designed = size;
      size = (size * width) / widest;

      // Centred in the height the design gave the line.
      const boxHeight = Number.isFinite(height)
        ? height
        : texts.length * LINE_STEP_EM * designed * lineHeight;
      offsetY = (boxHeight - texts.length * LINE_STEP_EM * size * lineHeight) / 2;
    }
  } else {
    // A word cannot wrap; one wider than the box (a long name) would spill
    // onto the photos, so the text is set smaller until the widest word fits.
    const widestWord = Math.max(
      0,
      ...paragraphs.flatMap((paragraph) =>
        paragraph.split(" ").map((word) => lineWidth(font, word, size, letterSpacing)),
      ),
    );

    if (widestWord > width) size = (size * width) / widestWord;

    const wrapAt = (s) =>
      paragraphs.flatMap((paragraph) => wrapParagraph(font, paragraph, s, width, letterSpacing));
    const tallness = (s) => wrapAt(s).length * LINE_STEP_EM * s * lineHeight;

    // "fit": also set smaller until the wrapped lines fit the box's height,
    // as large as they can be, and centred top to bottom.
    if (wrap === "fit" && Number.isFinite(height) && height > 0) {
      if (tallness(size) > height + 1e-9) {
        let low = 0;
        let high = size;

        for (let i = 0; i < 40; i += 1) {
          const mid = (low + high) / 2;
          if (tallness(mid) <= height) low = mid;
          else high = mid;
        }

        size = low;
      }

      offsetY = (height - tallness(size)) / 2;
    }

    texts = wrapAt(size);
  }

  const step = LINE_STEP_EM * size * lineHeight;

  const lines = texts.map((line, index) => {
    const advance = lineWidth(font, line, size, letterSpacing);
    const x =
      align === "center" ? (width - advance) / 2 : align === "right" ? width - advance : 0;

    return {
      text: line,
      x,
      baseline: offsetY + index * step + BASELINE_EM * size,
      width: advance,
    };
  });

  return { size, lines };
}

/**
 * The text box as one SVG path, relative to the box's top-left corner.
 *
 * @returns {{ d: string, size: number, lines: object[] }}
 */
export function textOutlinePath(font, text, options) {
  const layout = layoutText(font, text, options);
  const letterSpacing = options.letterSpacing || 0;

  const d = layout.lines
    .filter((line) => line.text.trim() !== "")
    .map((line) =>
      font
        .getPath(line.text, line.x, line.baseline, layout.size, { letterSpacing })
        .toPathData(3),
    )
    .join("");

  return { d, size: layout.size, lines: layout.lines };
}
