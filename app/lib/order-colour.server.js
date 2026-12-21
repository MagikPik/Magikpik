/**
 * Send Gelato the mug colour the customer actually bought.
 *
 * A design stores one Gelato product UID, so without this every order printed
 * on that one colour (the World's Best Award mug: blue) whatever the shopper
 * picked. Gelato's template lists each colourway under the same name as the
 * Shopify variant ("Ceramic Pink"), which is the link used here, the same one
 * the storefront preview already relies on (`pickTemplateVariant`).
 *
 * Anything uncertain (no title, no template, no match, Gelato unreachable)
 * leaves the target exactly as it was: the order still goes, as before.
 *
 * SERVER ONLY.
 */

import { asArray, toTrimmedString } from "./normalize.js";

const normalise = (value) => toTrimmedString(value).toLowerCase();

/**
 * The template colourway named like the Shopify variant, or null.
 *
 * @returns {{ gelatoVariantId: string, gelatoProductUid: string } | null}
 */
export function colourVariantFor(templateVariants, variantTitle) {
  const wanted = normalise(variantTitle);

  if (!wanted) return null;

  const match = asArray(templateVariants).find(
    (variant) => normalise(variant?.title || variant?.name) === wanted,
  );
  const productUid = toTrimmedString(match?.productUid);

  if (!productUid) return null;

  return {
    gelatoVariantId: toTrimmedString(match.id || match.templateVariantId),
    gelatoProductUid: productUid,
  };
}

/** The Shopify variant title of one line item on a (webhook-shaped) order. */
export function variantTitleForLineItem(order, shopifyLineItemId) {
  const id = toTrimmedString(shopifyLineItemId);

  if (!id) return "";

  const lineItem = asArray(order?.line_items).find(
    (item) => toTrimmedString(item?.id) === id,
  );

  return toTrimmedString(lineItem?.variant_title);
}

/**
 * Return a copy of `target` carrying the customer's colour, when it can be
 * told for certain. `templates` caches template lookups across one order.
 */
export async function applyCustomerColour(
  target,
  variantTitle,
  { getTemplateDetail, templates = new Map() } = {},
) {
  const title = toTrimmedString(variantTitle);
  const templateId = toTrimmedString(target?.gelatoTemplateId);

  if (!title || !templateId || typeof getTemplateDetail !== "function") {
    return target;
  }

  let template;

  try {
    if (!templates.has(templateId)) {
      templates.set(templateId, getTemplateDetail(templateId));
    }

    template = await templates.get(templateId);
  } catch (error) {
    console.error(
      `[fulfillment] mug colour not checked, Gelato template ${templateId} could not be loaded:`,
      error.message,
    );
    return { ...target, shopifyVariantTitle: title };
  }

  const colour = colourVariantFor(template?.variants, title);

  if (!colour) return { ...target, shopifyVariantTitle: title };

  return {
    ...target,
    shopifyVariantTitle: title,
    gelatoProductUid: colour.gelatoProductUid,
    gelatoVariantId: colour.gelatoVariantId || target.gelatoVariantId,
  };
}
