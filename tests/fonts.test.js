import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { FONT_DIR } from "../app/lib/fonts.server.js";
import { WEB_FONT_FAMILIES } from "../app/lib/layers.js";

/**
 * Every design face the admin can pick has to ship as a file, or the print
 * server (Linux, fontconfig) draws it in a fallback typeface.
 */
test("every design face ships a font file the renderer can load", () => {
  const files = fs.readdirSync(FONT_DIR).map((name) => name.toLowerCase());

  for (const { family } of WEB_FONT_FAMILIES) {
    const stem = family.replace(/\s+/g, "").toLowerCase();
    assert.ok(
      files.some((name) => name.startsWith(stem) && /\.(ttf|otf)$/.test(name)),
      `${family} has no file in ${path.basename(FONT_DIR)}`,
    );
  }
});
