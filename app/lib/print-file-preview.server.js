/**
 * The storefront preview, built from the print file itself.
 *
 * Gelato renders no preview at all when a customer's wording is set in a font
 * the client uploaded to Gelato (the product goes "active" with no images).
 * Those designs print from this app's own print file, in the exact fonts, so
 * their preview is that same file: what the customer approves is exactly what
 * prints, and nothing waits on Gelato.
 *
 * Only for designs whose every text layer is set in the exact-font engine
 * (print.text.engine "outline"); every other design keeps Gelato's preview.
 */

import sharpDefault from "sharp";

import { LAYER_TYPES, normalizeLayers } from "./layers.js";
import { composePrintFile } from "./print-file.server.js";
import { hasPrintArea, resolvePrintGeometry } from "./print-geometry.js";
import { readAsset, storeAsset } from "./storage.server.js";

/** Width of the preview image; the print file is 2409 px wide. */
export const PREVIEW_WIDTH = 1600;

export function previewsFromPrintFile(mapping) {
  if (!mapping || !hasPrintArea(resolvePrintGeometry(mapping))) return false;

  const texts = normalizeLayers(mapping.layers).filter((layer) => layer.type === LAYER_TYPES.TEXT);

  return texts.length > 0 && texts.every((layer) => layer.print?.text?.engine === "outline");
}

/**
 * @returns {Promise<{ ok: true, key: string, mockups: { key: string, isPrimary: boolean }[] }
 *                 | { ok: false, code: string, error: string }>}
 */
export async function renderPrintFilePreview(
  { shop, mapping, artworkKey, textValues },
  {
    compose = composePrintFile,
    read = readAsset,
    storePreview = storeAsset,
    sharp = sharpDefault,
    env = process.env,
  } = {},
) {
  let printFile = null;

  const result = await compose(
    { shop, mapping, artworkKey, textValues },
    {
      read,
      sharp,
      env,
      // Kept in memory: a preview is not an order, so nothing is stored as one.
      store: async (buffer) => {
        printFile = buffer;
        return "preview-only";
      },
    },
  );

  if (!result?.ok || !printFile) {
    console.error("[print-preview] print file could not be built:", result?.error);

    return {
      ok: false,
      code: "PREVIEW_FAILED",
      error: "The preview could not be generated for this design.",
    };
  }

  const image = await sharp(printFile)
    .resize({ width: PREVIEW_WIDTH })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 88 })
    .toBuffer();

  const key = await storePreview(image, {
    mimeType: "image/jpeg",
    prefix: `mockups/${String(shop || "shop").replace(/\./g, "_")}`,
  });

  return { ok: true, key, mockups: [{ key, isPrimary: true }] };
}
