/**
 * One Shopify order, one Gelato order.
 *
 * Gelato's own Shopify app imports every Shopify order as an unpersonalised
 * "pending personalisation" copy, labelled with the Shopify number (1007). We
 * send the real order ourselves, with the print file, so that copy is a second
 * order for the client to track and it keeps asking for personalisation.
 * Once ours is in, the copy is cancelled.
 *
 * Only an exact match is ever touched: Gelato's Shopify channel, the same
 * Shopify order id, still waiting for personalisation and carrying no print
 * file. Anything else is left alone.
 *
 * SERVER ONLY.
 */

import { asArray, toTrimmedString } from "./normalize.js";
import {
  cancelGelatoOrder,
  getGelatoOrder,
  searchGelatoOrders,
} from "./gelato-orders.server.js";

const PENDING = "pending_personalization";

/** "#1007" → "1007": the number the client sees in Shopify and Gelato. */
export function orderNumberReference(shopifyOrderName) {
  return toTrimmedString(shopifyOrderName).replace(/^#/, "").trim();
}

function externalOrderId(order) {
  const entry = asArray(order?.metadata).find(
    (item) => item?.key === "externalOrderId",
  );

  return toTrimmedString(entry?.value);
}

/** True only for Gelato's own untouched copy of this exact Shopify order. */
export function isGelatoShopifyDuplicate(order, { shopifyOrderId, orderNumber }) {
  if (!order) return false;
  if (order.channel !== "shopify") return false;
  if (toTrimmedString(order.orderReferenceId) !== toTrimmedString(orderNumber)) return false;
  if (!toTrimmedString(shopifyOrderId)) return false;
  if (externalOrderId(order) !== toTrimmedString(shopifyOrderId)) return false;
  // The status, not the type: a cancelled copy keeps its type.
  if (order.fulfillmentStatus !== PENDING) return false;

  return asArray(order.items).every((item) => asArray(item?.files).length === 0);
}

const defaultGelato = {
  search: (text) => searchGelatoOrders(text),
  get: async (id) => (await getGelatoOrder(id)).raw,
  cancel: (id) => cancelGelatoOrder(id),
};

/**
 * Cancel Gelato's duplicate of one Shopify order. Never throws: a failure here
 * leaves an extra order to cancel by hand, nothing worse.
 *
 * @returns {Promise<{ cancelled: string[], error?: string }>}
 */
export async function cancelGelatoShopifyDuplicates(
  { shopifyOrderId, orderNumber, keepGelatoOrderId = "" },
  gelato = defaultGelato,
) {
  const cancelled = [];

  if (!toTrimmedString(orderNumber) || !toTrimmedString(shopifyOrderId)) {
    return { cancelled };
  }

  try {
    const found = await gelato.search(orderNumber);

    for (const summary of asArray(found)) {
      const id = toTrimmedString(summary?.id);

      if (!id || id === toTrimmedString(keepGelatoOrderId)) continue;
      if (summary.channel && summary.channel !== "shopify") continue;
      if (toTrimmedString(summary.orderReferenceId) !== toTrimmedString(orderNumber)) continue;

      // The search result is a summary; the full order carries the Shopify id.
      const order = await gelato.get(id);

      if (!isGelatoShopifyDuplicate(order, { shopifyOrderId, orderNumber })) continue;

      await gelato.cancel(id);
      cancelled.push(id);
    }

    return { cancelled };
  } catch (error) {
    console.error(
      `[fulfillment] Gelato's duplicate of order ${orderNumber} was not cancelled:`,
      error.message,
    );

    return { cancelled, error: error.message };
  }
}
