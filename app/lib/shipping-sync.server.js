/**
 * When Gelato ships an order, mark the Shopify order fulfilled with tracking.
 *
 * Shopify then sends its own "Your order is on the way" email under the
 * Shopify order number, so every customer message keeps coming from Shopify.
 *
 * Gelato's Shopify app may still hold the order at its own location, where
 * Shopify lets no other app fulfil it. Once Gelato has released it (its copy
 * is cancelled when ours is submitted), it is moved to the shop's location
 * first. An order that cannot be fulfilled is left for the next run with the
 * reason recorded; nothing here ever marks an unshipped order fulfilled.
 *
 * SERVER ONLY.
 */

import defaultPrisma from "../db.server.js";
import { asArray, toTrimmedString } from "./normalize.js";
import { FULFILLMENT_STATUS } from "./fulfillment-status.js";
import { getGelatoOrder as defaultGetGelatoOrder } from "./gelato-orders.server.js";

const SHIPPED_STATUSES = new Set(["shipped", "delivered"]);

// Gelato's shipping method name → the carrier name Shopify recognises, so the
// shipping email names the right carrier. Unknown ones pass through as-is.
const CARRIERS = [
  [/royal\s*mail/i, "Royal Mail"],
  [/parcelforce/i, "Parcelforce"],
  [/evri|hermes/i, "Evri"],
  [/\bdpd\b/i, "DPD UK"],
  [/\bdhl\b/i, "DHL Express"],
  [/\bups\b/i, "UPS"],
  [/fedex/i, "FedEx"],
  [/\busps\b/i, "USPS"],
  [/yodel/i, "Yodel"],
  [/\bgls\b/i, "GLS"],
  [/postnl/i, "PostNL"],
];

export function carrierName(shipmentMethodName) {
  const name = toTrimmedString(shipmentMethodName);

  if (!name) return "";

  const match = CARRIERS.find(([pattern]) => pattern.test(name));

  return match ? match[1] : name;
}

/**
 * What Gelato says about delivery, per Shopify line item.
 *
 * @returns {{ shipped: boolean, lines: Array<{ shopifyLineItemId: string,
 *   number: string, url: string, company: string }> }}
 */
export function shipmentFromGelatoOrder(gelatoOrder) {
  const status = toTrimmedString(gelatoOrder?.fulfillmentStatus).toLowerCase();

  if (!SHIPPED_STATUSES.has(status)) return { shipped: false, lines: [] };

  const packages = asArray(gelatoOrder?.shipment?.packages);
  const company = carrierName(gelatoOrder?.shipment?.shipmentMethodName);

  const lines = asArray(gelatoOrder?.items)
    .filter((item) => toTrimmedString(item?.itemReferenceId))
    .map((item) => {
      const pack =
        packages.find((candidate) =>
          asArray(candidate?.orderItemIds).includes(item.id),
        ) || packages[0];

      return {
        shopifyLineItemId: toTrimmedString(item.itemReferenceId),
        number: toTrimmedString(pack?.trackingCode),
        url: toTrimmedString(pack?.trackingUrl),
        company,
      };
    });

  return { shipped: true, lines };
}

/**
 * Decide, for our line items, which Shopify fulfillment orders can be
 * fulfilled now and which must first be moved to the shop's own location.
 *
 * @param {Array<{ id: string, supportedActions: string[], isFulfillmentService: boolean,
 *   lineItems: Array<{ id: string, lineItemId: string, remainingQuantity: number }> }>} fulfillmentOrders
 * @param {string[]} lineItemIds Shopify line item ids (numeric strings).
 */
export function planShopifyFulfillment(fulfillmentOrders, lineItemIds) {
  const wanted = new Set(asArray(lineItemIds).map(toTrimmedString));
  const plan = { fulfill: [], move: [], blocked: [], done: false };
  let seen = false;

  for (const order of asArray(fulfillmentOrders)) {
    const ours = asArray(order?.lineItems).filter((line) =>
      wanted.has(toTrimmedString(line?.lineItemId)),
    );

    if (ours.length > 0) seen = true;

    const open = ours.filter((line) => Number(line.remainingQuantity) > 0);

    if (open.length === 0) continue;

    const actions = asArray(order.supportedActions);

    if (!order.isFulfillmentService && actions.includes("CREATE_FULFILLMENT")) {
      plan.fulfill.push({
        fulfillmentOrderId: order.id,
        fulfillmentOrderLineItems: open.map((line) => ({
          id: line.id,
          quantity: Number(line.remainingQuantity),
        })),
      });
    } else if (actions.includes("MOVE")) {
      plan.move.push(order.id);
    } else {
      plan.blocked.push(order.id);
    }
  }

  // Our lines are on the order but nothing is left to fulfil: done already
  // (by hand in Shopify, or by an earlier run).
  plan.done =
    seen &&
    plan.fulfill.length === 0 &&
    plan.move.length === 0 &&
    plan.blocked.length === 0;

  return plan;
}

async function fulfilOneOrder({ shopify, shopifyOrderId, lineIds, tracking }) {
  let orders = await shopify.getFulfillmentOrders(shopifyOrderId);
  let plan = planShopifyFulfillment(orders, lineIds);

  if (plan.move.length > 0) {
    const locationId = await shopify.getMerchantLocationId();

    if (!locationId) {
      throw new Error("the shop has no location of its own to fulfil from");
    }

    for (const id of plan.move) {
      await shopify.moveFulfillmentOrder(id, locationId, { shopifyOrderId });
    }

    orders = await shopify.getFulfillmentOrders(shopifyOrderId);
    plan = planShopifyFulfillment(orders, lineIds);
  }

  if (plan.done) return { alreadyFulfilled: true };

  if (plan.fulfill.length === 0) {
    throw new Error(
      plan.blocked.length > 0
        ? "it is still held by another fulfilment app (Gelato's Shopify app)"
        : "its items were not found on the Shopify order",
    );
  }

  const trackingInfo = { number: tracking.number };
  if (tracking.url) trackingInfo.url = tracking.url;
  if (tracking.company) trackingInfo.company = tracking.company;

  const fulfillment = await shopify.createFulfillment({
    lineItemsByFulfillmentOrder: plan.fulfill,
    trackingInfo,
    notifyCustomer: true,
  });

  return { fulfillmentId: toTrimmedString(fulfillment?.id) };
}

/**
 * Check every order sent to Gelato and fulfil in Shopify the ones that shipped.
 *
 * @returns {Promise<{ checked: number, fulfilled: number, errors: string[] }>}
 */
export async function syncShippedOrders(
  { shop },
  { prisma = defaultPrisma, shopify, getGelatoOrder = defaultGetGelatoOrder } = {},
) {
  const rows = (
    await prisma.gelatoOrderItem.findMany({
      where: { shop, status: FULFILLMENT_STATUS.submitted },
    })
  ).filter((row) => toTrimmedString(row.gelatoOrderId));

  const byGelatoOrder = new Map();

  for (const row of rows) {
    const list = byGelatoOrder.get(row.gelatoOrderId) || [];
    list.push(row);
    byGelatoOrder.set(row.gelatoOrderId, list);
  }

  const result = { checked: byGelatoOrder.size, fulfilled: 0, errors: [] };

  for (const [gelatoOrderId, group] of byGelatoOrder) {
    const orderName = toTrimmedString(group[0].shopifyOrderName) || group[0].shopifyOrderId;

    try {
      const response = await getGelatoOrder(gelatoOrderId);
      const gelatoOrder = response?.raw || response;
      const gelatoStatus = toTrimmedString(gelatoOrder?.fulfillmentStatus);
      const shipment = shipmentFromGelatoOrder(gelatoOrder);

      if (!shipment.shipped) {
        if (gelatoStatus && gelatoStatus !== group[0].gelatoOrderStatus) {
          await prisma.gelatoOrderItem.updateMany({
            where: { id: { in: group.map((row) => row.id) } },
            data: { gelatoOrderStatus: gelatoStatus },
          });
        }
        continue;
      }

      const lineIds = group.map((row) => toTrimmedString(row.shopifyLineItemId));
      const tracking =
        shipment.lines.find((line) => lineIds.includes(line.shopifyLineItemId)) ||
        shipment.lines[0] || { number: "", url: "", company: "" };

      let outcome;

      try {
        outcome = await fulfilOneOrder({
          shopify,
          shopifyOrderId: group[0].shopifyOrderId,
          lineIds,
          tracking,
        });
      } catch (error) {
        const reason = `Shipped by Gelato, but order ${orderName} could not be marked fulfilled in Shopify: ${error.message}`;

        result.errors.push(reason);

        for (const row of group) {
          await prisma.gelatoOrderItem.update({
            where: { id: row.id },
            data: {
              gelatoOrderStatus: gelatoStatus,
              requestPayload: {
                ...(row.requestPayload || {}),
                shipping: { ...tracking, error: reason, checkedAt: new Date().toISOString() },
              },
            },
          });
        }
        continue;
      }

      for (const row of group) {
        await prisma.gelatoOrderItem.update({
          where: { id: row.id },
          data: {
            status: FULFILLMENT_STATUS.shipped,
            gelatoOrderStatus: gelatoStatus,
            requestPayload: {
              ...(row.requestPayload || {}),
              shipping: {
                ...tracking,
                fulfilledAt: new Date().toISOString(),
                shopifyFulfillmentId: outcome.fulfillmentId || null,
                alreadyFulfilled: Boolean(outcome.alreadyFulfilled),
              },
            },
          },
        });
      }

      result.fulfilled += 1;
    } catch (error) {
      result.errors.push(`Order ${orderName}: ${error.message}`);
    }
  }

  return result;
}
