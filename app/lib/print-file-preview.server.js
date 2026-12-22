/**
 * The storefront preview for designs Gelato cannot draw itself.
 *
 * Gelato renders no preview at all when a customer's wording is set in a font
 * the client uploaded to Gelato (the product goes "active" with no images).
 * Those designs print from this app's own print file, in the exact fonts. The
 * preview sends that same finished file into a plain full-wrap mug template,
 * so Gelato shows it on the mug, in the customer's colour: what the customer
 * approves is exactly what prints.
 *
 * Only for designs Gelato cannot draw: every text layer is set in the
 * exact-font engine (print.text.engine "outline") and the customer's own text
 * is in a font the client uploaded. Every other design keeps its own template.
 */

import sharpDefault from "sharp";

import { renderGelatoMockup } from "./gelato-mockup.server.js";
import { LAYER_TYPES, normalizeLayers } from "./layers.js";
import { composePrintFile } from "./print-file.server.js";
import { hasPrintArea, resolvePrintGeometry } from "./print-geometry.js";
import { FULFILMENT_TTL_MS, buildSignedAssetUrl } from "./signed-urls.server.js";
import { readAsset, storeAsset as storeAssetDefault } from "./storage.server.js";

/**
 * The client's "Pop Art Superhero Mug – Pet" template: one photo area over the
 * whole 11oz wrap (204x96 mm, inside the 4 mm bleed), no text, in white, pink
 * and black. The print file fills it edge to edge. PRINT_PREVIEW_TEMPLATE_ID
 * points it elsewhere without a deploy.
 */
export const PRINT_PREVIEW_TEMPLATE_ID = "66b827b4-02e8-4a30-aade-fe367881801e";
const PRINT_PREVIEW_PLACEHOLDER = "Client image";

/** The faces the client uploaded to Gelato, which its previews cannot set. */
export const CLIENT_UPLOADED_FONT_FILES = Object.freeze([
  "PlayfairDisplaySC-Black.ttf",
  "Oswald-Variable-client.ttf",
  "Montserrat-SemiBold.ttf",
]);

export function previewsFromPrintFile(mapping) {
  if (!mapping || !hasPrintArea(resolvePrintGeometry(mapping))) return false;

  const texts = normalizeLayers(mapping.layers).filter((layer) => layer.type === LAYER_TYPES.TEXT);

  return (
    texts.length > 0 &&
    texts.every((layer) => layer.print?.text?.engine === "outline") &&
    texts.some(
      (layer) =>
        layer.editable !== false &&
        CLIENT_UPLOADED_FONT_FILES.includes(layer.print?.text?.fontFile),
    )
  );
}

/**
 * @returns the result of renderGelatoMockup, or
 *          { ok: false, code: "PREVIEW_FAILED", error } when the print file
 *          cannot be built.
 */
export async function renderPrintFileMockup(
  { shop, mapping, artworkKey, textValues, variantTitle = "", baseUrl, timeoutMs },
  {
    compose = composePrintFile,
    read = readAsset,
    sharp = sharpDefault,
    env = process.env,
    storeAsset = storeAssetDefault,
    sign = buildSignedAssetUrl,
    renderMockup = renderGelatoMockup,
    store,
  } = {},
) {
  let printFile = null;

  const composed = await compose(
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

  if (!composed?.ok || !printFile) {
    console.error("[print-preview] print file could not be built:", composed?.error);

    return {
      ok: false,
      code: "PREVIEW_FAILED",
      error: "The preview could not be generated for this design.",
    };
  }

  // Full size, white behind (the mug is white where nothing is printed).
  const image = await sharp(printFile)
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 92 })
    .toBuffer();

  const key = await storeAsset(image, {
    mimeType: "image/jpeg",
    prefix: `mockups/${String(shop || "shop").replace(/\./g, "_")}`,
  });

  const artworkUrl = sign(key, { ttlMs: FULFILMENT_TTL_MS, requireAbsolute: true, baseUrl });
  const templateId = String(env?.PRINT_PREVIEW_TEMPLATE_ID || "").trim() || PRINT_PREVIEW_TEMPLATE_ID;

  console.log(`[print-preview] drawing the print file on the mug (template ${templateId})`);

  return renderMockup(
    {
      shop,
      mapping: {
        id: mapping?.id,
        gelatoTemplateId: templateId,
        gelatoPlaceholderName: PRINT_PREVIEW_PLACEHOLDER,
        layers: [],
      },
      artworkUrl,
      // Every word is already in the print file.
      textValues: {},
      variantTitle,
      timeoutMs,
    },
    { store },
  );
}
