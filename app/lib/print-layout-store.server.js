/**
 * Print settings kept per Gelato design, so they outlive the product setup.
 *
 * A design's print positions live on its product mapping. When a product is
 * re-created its mapping is new and has none: previews in the client's own
 * fonts fail and orders are held with nothing to print. This store keeps a
 * copy under the Gelato template, and hands it to the next mapping that uses
 * the same template.
 *
 * Only while the design is unchanged. A layout from before the client's last
 * edit in Gelato could print the wrong design, so it is never reused; the
 * admin shows the design as missing its print settings instead.
 *
 * SERVER ONLY.
 */

import { getGelatoTemplateDetail } from "./gelato-catalog.server.js";
import { LAYER_TYPES, normalizeLayers } from "./layers.js";
import { toTrimmedString } from "./normalize.js";

/** Keep (or replace) the print settings of one Gelato design. */
export async function rememberPrintLayout(
  db,
  { shop, gelatoTemplateId, layers, printFileRequirements, designedAt },
) {
  const data = { layers, printFileRequirements, designedAt: new Date(designedAt) };

  return db.printLayout.upsert({
    where: { shop_gelatoTemplateId: { shop, gelatoTemplateId } },
    create: { shop, gelatoTemplateId, ...data },
    update: data,
  });
}

/** A picture only the print has, such as a background: nothing to match. */
const isPrintOnly = (layer) =>
  layer.type === LAYER_TYPES.IMAGE && layer.editable === false && Boolean(layer.print?.imageKey);

/**
 * Put saved print placements onto a mapping's layers.
 *
 * @returns {object[] | null} null unless every layer has a placement and every
 *   saved placement has a home: half a layout prints half a design.
 */
export function withSavedPlacements(layers, savedLayers) {
  const current = normalizeLayers(layers);
  const saved = normalizeLayers(savedLayers);
  const keyOf = (layer) => `${layer.type}:${layer.name}`;
  const byKey = new Map(saved.map((layer) => [keyOf(layer), layer]));
  const names = new Set(current.map(keyOf));

  if (current.length === 0 || !current.every((layer) => byKey.get(keyOf(layer))?.print)) return null;

  const extra = saved.filter((layer) => !names.has(keyOf(layer)));
  if (!extra.every(isPrintOnly)) return null;

  return [...current.map((layer) => ({ ...layer, print: byKey.get(keyOf(layer)).print })), ...extra];
}

/**
 * The saved print settings for a mapping about to be stored, or null.
 *
 * Never throws: a merchant can always save a product, with or without them.
 */
export async function savedPrintSettings(
  { shop, gelatoTemplateId, layers },
  { db, getTemplate = getGelatoTemplateDetail } = {},
) {
  const templateId = toTrimmedString(gelatoTemplateId);
  if (!templateId || !db?.printLayout) return null;

  try {
    const saved = await db.printLayout.findUnique({
      where: { shop_gelatoTemplateId: { shop, gelatoTemplateId: templateId } },
    });
    if (!saved) return null;

    const template = await getTemplate(templateId);
    const editedAt = Date.parse(template?.raw?.updatedAt);

    if (!(editedAt <= new Date(saved.designedAt).getTime())) {
      console.warn(`[print-layout] template ${templateId} was edited after its print settings were saved; not reused`);
      return null;
    }

    const placed = withSavedPlacements(layers, saved.layers);
    if (!placed) {
      console.warn(`[print-layout] template ${templateId} no longer has the same layers; print settings not reused`);
      return null;
    }

    return { layers: placed, printFileRequirements: saved.printFileRequirements };
  } catch (error) {
    console.error("[print-layout] saved print settings could not be read:", error.message);
    return null;
  }
}
