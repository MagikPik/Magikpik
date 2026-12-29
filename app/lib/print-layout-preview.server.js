/**
 * The print file of a design being set up, drawn before anything is saved.
 *
 * Drawn by composePrintFile, the code orders use, so what the merchant checks
 * is what prints. Nothing is stored: the picture goes straight back to the page.
 *
 * SERVER ONLY.
 */

import sharpDefault from "sharp";

import { normalizeLayers } from "./layers.js";
import { toTrimmedString } from "./normalize.js";
import { composePrintFile } from "./print-file.server.js";
import { readAsset } from "./storage.server.js";

const MAX_LAYERS = 60;
const PREVIEW_WIDTH = 1400;

/** Designs a new one can take its print layout from: those that have one. */
export async function listPrintLayoutSources(shop, { db, missing }) {
  const rows = await db.productMapping.findMany({
    where: { shop, status: "ACTIVE" },
    orderBy: { shopifyProductTitle: "asc" },
    select: {
      id: true,
      shopifyProductTitle: true,
      designLabel: true,
      gelatoProductUid: true,
      printFileRequirements: true,
      layers: true,
    },
  });

  return rows
    .filter((row) => !missing(row))
    .map((row) => ({
      id: row.id,
      title: [row.shopifyProductTitle, row.designLabel].filter(Boolean).join(" – "),
      gelatoProductUid: row.gelatoProductUid || "",
      printFileRequirements: row.printFileRequirements,
      layers: normalizeLayers(row.layers),
    }));
}

/**
 * Pictures of this shop's designs only. The keys come from the browser, and
 * the same store holds customers' photos and other shops' files.
 */
export function isDesignPicture(shop, key) {
  const folder = String(shop).replace(/[^a-zA-Z0-9_-]/g, "_");
  const value = toTrimmedString(key);

  return !value.includes("..") && [`layers/${folder}/`, `backgrounds/${folder}/`].some((start) => value.startsWith(start));
}

/** A stand-in photo in the shape the AI draws at, so it is cropped the same. */
async function samplePhoto(sharp, aspectRatio) {
  const [w, h] = (toTrimmedString(aspectRatio).match(/^(\d{1,2}):(\d{1,2})$/) || [0, 3, 4]).slice(1).map(Number);
  const scale = 1200 / Math.max(w || 3, h || 4);
  const [width, height] = [Math.round((w || 3) * scale), Math.round((h || 4) * scale)];
  const r = Math.min(width, height) * 0.2;
  const [cx, cy] = [width / 2, height * 0.38];

  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<rect width="${width}" height="${height}" fill="#8fb8d8"/>` +
        `<ellipse cx="${cx}" cy="${height}" rx="${r * 1.9}" ry="${height - cy - r * 1.15}" fill="#33506b"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#efc9a4"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
}

/**
 * @returns {Promise<{ ok: true, image: string, missing: string[] } | { ok: false, error: string }>}
 *   image: a data URL; missing: parts of the design the file does not have.
 */
export async function previewPrintLayout(
  { shop, layers, printFileRequirements, backgroundImageKey, aspectRatio },
  { read = readAsset, sharp = sharpDefault, env = process.env, compose = composePrintFile } = {},
) {
  const design = normalizeLayers(layers);

  if (design.length === 0) return { ok: false, error: "Load the Gelato template first." };
  if (design.length > MAX_LAYERS) return { ok: false, error: "This design has too many layers to preview." };

  let file = null;

  const result = await compose(
    {
      shop,
      mapping: { layers: design, printFileRequirements, backgroundImageKey },
      artworkBuffer: await samplePhoto(sharp, aspectRatio),
      // No wording of its own: each name shows the design's sample text, as
      // Gelato's picture does, so the two can be compared.
      textValues: {},
    },
    {
      read: async (key) => {
        if (!isDesignPicture(shop, key)) throw new Error("Not a picture of this shop's designs.");
        return read(key);
      },
      store: async (buffer) => {
        file ??= buffer;
        return "preview";
      },
      sharp,
      env,
    },
  );

  if (!result.ok) return { ok: false, error: result.error };

  const jpeg = await sharp(file).resize({ width: PREVIEW_WIDTH }).jpeg({ quality: 85 }).toBuffer();

  return {
    ok: true,
    image: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    missing: [...new Set([...(result.missingLayers || []), ...(result.unsuppliedLayers || [])])],
  };
}
