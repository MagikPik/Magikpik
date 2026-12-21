/**
 * The Shopify side of marking an order shipped: read its fulfillment orders,
 * move one to the shop's own location, and create the fulfillment with
 * tracking. Thin wrappers over the Admin GraphQL API, used by
 * `shipping-sync.server.js`.
 *
 * SERVER ONLY.
 */

import { asArray, toTrimmedString } from "./normalize.js";

const FULFILLMENT_ORDERS_QUERY = `#graphql
  query FulfillmentOrders($id: ID!) {
    order(id: $id) {
      fulfillmentOrders(first: 20) {
        nodes {
          id
          status
          requestStatus
          supportedActions { action }
          assignedLocation { location { id isFulfillmentService } }
          lineItems(first: 50) {
            nodes {
              id
              remainingQuantity
              inventoryItemId
              lineItem { id }
            }
          }
        }
      }
    }
  }
`;

const LOCATIONS_QUERY = `#graphql
  query ShopLocations {
    locations(first: 50) {
      nodes { id isActive isFulfillmentService fulfillsOnlineOrders }
    }
  }
`;

const MOVE_MUTATION = `#graphql
  mutation MoveFulfillmentOrder($id: ID!, $newLocationId: ID!) {
    fulfillmentOrderMove(id: $id, newLocationId: $newLocationId) {
      movedFulfillmentOrder { id }
      userErrors { field message }
    }
  }
`;

const ACTIVATE_MUTATION = `#graphql
  mutation ActivateInventory($inventoryItemId: ID!, $locationId: ID!) {
    inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
      inventoryLevel { id }
      userErrors { field message }
    }
  }
`;

const CREATE_MUTATION = `#graphql
  mutation CreateFulfillment($fulfillment: FulfillmentInput!) {
    fulfillmentCreate(fulfillment: $fulfillment) {
      fulfillment { id status }
      userErrors { field message }
    }
  }
`;

const lastSegment = (gid) => toTrimmedString(gid).split("/").pop();

async function run(admin, query, variables) {
  const response = await admin.graphql(query, { variables });
  const body = await response.json();

  if (body?.errors?.length) {
    throw new Error(body.errors.map((error) => error.message).join("; "));
  }

  return body?.data || {};
}

function userErrorText(errors) {
  return asArray(errors)
    .map((error) => toTrimmedString(error?.message))
    .filter(Boolean)
    .join("; ");
}

export function createShopifyFulfillmentClient(admin) {
  async function getFulfillmentOrders(shopifyOrderId) {
    const id = toTrimmedString(shopifyOrderId);
    const data = await run(admin, FULFILLMENT_ORDERS_QUERY, {
      id: id.startsWith("gid://") ? id : `gid://shopify/Order/${id}`,
    });

    return asArray(data?.order?.fulfillmentOrders?.nodes).map((order) => ({
      id: order.id,
      status: order.status,
      requestStatus: order.requestStatus,
      supportedActions: asArray(order.supportedActions).map((item) => item.action),
      isFulfillmentService: Boolean(order.assignedLocation?.location?.isFulfillmentService),
      lineItems: asArray(order.lineItems?.nodes).map((line) => ({
        id: line.id,
        lineItemId: lastSegment(line.lineItem?.id),
        remainingQuantity: Number(line.remainingQuantity) || 0,
        inventoryItemId: toTrimmedString(line.inventoryItemId),
      })),
    }));
  }

  async function getMerchantLocationId() {
    const data = await run(admin, LOCATIONS_QUERY, {});
    const own = asArray(data?.locations?.nodes).filter(
      (location) => location.isActive && !location.isFulfillmentService,
    );

    return (own.find((location) => location.fulfillsOnlineOrders) || own[0])?.id || "";
  }

  async function tryMove(id, newLocationId) {
    const data = await run(admin, MOVE_MUTATION, { id, newLocationId });
    const payload = data?.fulfillmentOrderMove;

    return {
      movedId: toTrimmedString(payload?.movedFulfillmentOrder?.id),
      error: userErrorText(payload?.userErrors),
    };
  }

  async function moveFulfillmentOrder(id, locationId, { shopifyOrderId } = {}) {
    let attempt = await tryMove(id, locationId);

    // Products made by Gelato's app are stocked only at Gelato's location;
    // Shopify refuses the move until the item exists at the destination.
    if (!attempt.movedId && /stock|inventory/i.test(attempt.error) && shopifyOrderId) {
      const order = (await getFulfillmentOrders(shopifyOrderId)).find((item) => item.id === id);

      for (const line of asArray(order?.lineItems)) {
        if (!line.inventoryItemId) continue;

        const data = await run(admin, ACTIVATE_MUTATION, {
          inventoryItemId: line.inventoryItemId,
          locationId,
        });
        const error = userErrorText(data?.inventoryActivate?.userErrors);

        if (error) throw new Error(`the mug could not be stocked at the shop's location: ${error}`);
      }

      attempt = await tryMove(id, locationId);
    }

    if (!attempt.movedId) {
      throw new Error(`it could not be moved to the shop's location: ${attempt.error || "no reason given"}`);
    }

    return attempt.movedId;
  }

  async function createFulfillment(fulfillment) {
    const data = await run(admin, CREATE_MUTATION, { fulfillment });
    const payload = data?.fulfillmentCreate;
    const error = userErrorText(payload?.userErrors);

    if (error || !payload?.fulfillment) {
      throw new Error(error || "Shopify did not create the fulfillment");
    }

    return payload.fulfillment;
  }

  return { getFulfillmentOrders, getMerchantLocationId, moveFulfillmentOrder, createFulfillment };
}
