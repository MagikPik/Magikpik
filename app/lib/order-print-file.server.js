/**
 * Show the print file sent to Gelato on the Shopify order.
 *
 * Shopify offers no API for writing to an order's timeline, so the record goes
 * where a merchant will still see it on the order page:
 *
 *   - a line appended to the order note, naming the Gelato order and the link;
 *   - a pinned order metafield "Print file" listing every item's link.
 *
 * Both need the `write_orders` scope. Publishing is a courtesy to the merchant,
 * not part of fulfilment: it never throws, so a missing scope or an API error
 * can never undo an order Gelato has already accepted.
 *
 * SERVER ONLY.
 */

import { asArray, toTrimmedString } from "./normalize.js";

export const PRINT_FILE_METAFIELD = {
  namespace: "magikpik",
  key: "print_files",
  type: "list.url",
  name: "Print file",
};

function noteLine({ gelatoOrderId, printFileUrl }) {
  return `Print file sent to Gelato (order ${gelatoOrderId}): ${printFileUrl}`;
}

/**
 * The order note with one line per item appended.
 *
 * A Gelato order already named in the note is not added again, so a retried or
 * re-approved order never repeats itself. Keyed on the Gelato order rather than
 * the URL, because the URL is re-signed on every attempt.
 */
export function appendNoteLines(existingNote, items) {
  const note = toTrimmedString(existingNote);
  const lines = [];

  for (const item of asArray(items)) {
    if (note.includes(`(order ${item.gelatoOrderId}):`)) continue;

    const line = noteLine(item);
    if (!lines.includes(line)) lines.push(line);
  }

  if (lines.length === 0) return note;

  return note ? `${note}\n\n${lines.join("\n")}` : lines.join("\n");
}

/** A link without its signature, so a re-signed link matches the old one. */
function urlPath(url) {
  return toTrimmedString(url).split("?")[0];
}

/**
 * The order's print-file links after adding `urls`.
 *
 * Keeps links from earlier submissions of the same order (an order whose items
 * went to Gelato at different times), and replaces a link whose file is sent
 * again with its newly signed version.
 */
function mergePrintFileUrls(existingValue, urls) {
  let existing = [];

  try {
    existing = asArray(JSON.parse(existingValue || "[]"));
  } catch {
    existing = [];
  }

  const fresh = new Map(urls.map((url) => [urlPath(url), url]));
  const merged = existing.map((url) => fresh.get(urlPath(url)) || url);

  for (const url of urls) {
    if (!merged.some((value) => urlPath(value) === urlPath(url))) merged.push(url);
  }

  return merged;
}

async function run(admin, query, variables) {
  const response = await admin.graphql(query, { variables });
  const body = await response.json();

  if (body?.errors?.length) {
    throw new Error(body.errors.map((error) => error.message).join("; "));
  }

  return body?.data || {};
}

function userErrors(result) {
  return asArray(result?.userErrors).filter(Boolean);
}

/**
 * Write the print-file links onto a Shopify order.
 *
 * @param {object} admin  Admin API client from `authenticate.*`.
 * @param {{ shopifyOrderId: string,
 *           items: { printFileUrl: string, gelatoOrderId: string }[] }} input
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function publishPrintFile(admin, { shopifyOrderId, items }) {
  const list = asArray(items).filter((item) => toTrimmedString(item?.printFileUrl));
  const id = toTrimmedString(shopifyOrderId);

  if (!admin || !id || list.length === 0) {
    return { ok: false, error: "Nothing to publish." };
  }

  const ownerId = id.startsWith("gid://") ? id : `gid://shopify/Order/${id}`;

  try {
    // Pinned, so the field shows on every order page. "Already exists" is the
    // normal case after the first order and is not an error.
    const created = await run(
      admin,
      `#graphql
        mutation CreatePrintFileDefinition($definition: MetafieldDefinitionInput!) {
          metafieldDefinitionCreate(definition: $definition) {
            createdDefinition { id }
            userErrors { field message code }
          }
        }`,
      {
        definition: {
          name: PRINT_FILE_METAFIELD.name,
          namespace: PRINT_FILE_METAFIELD.namespace,
          key: PRINT_FILE_METAFIELD.key,
          type: PRINT_FILE_METAFIELD.type,
          ownerType: "ORDER",
          pin: true,
        },
      },
    );

    const definitionErrors = userErrors(created?.metafieldDefinitionCreate).filter(
      (error) => error.code !== "TAKEN",
    );

    if (definitionErrors.length > 0) {
      console.warn(
        "[print-file] metafield definition not created:",
        definitionErrors.map((error) => error.message).join("; "),
      );
    }

    const current = await run(
      admin,
      `#graphql
        query OrderNote($id: ID!) {
          order(id: $id) {
            note
            metafield(namespace: "magikpik", key: "print_files") { value }
          }
        }`,
      { id: ownerId },
    );

    const note = appendNoteLines(current?.order?.note, list);

    if (note !== toTrimmedString(current?.order?.note)) {
      const updated = await run(
        admin,
        `#graphql
          mutation UpdateOrderNote($input: OrderInput!) {
            orderUpdate(input: $input) {
              order { id }
              userErrors { field message }
            }
          }`,
        { input: { id: ownerId, note } },
      );

      const errors = userErrors(updated?.orderUpdate);
      if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));
    }

    const set = await run(
      admin,
      `#graphql
        mutation SetPrintFiles($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) {
            metafields { id }
            userErrors { field message }
          }
        }`,
      {
        metafields: [
          {
            ownerId,
            namespace: PRINT_FILE_METAFIELD.namespace,
            key: PRINT_FILE_METAFIELD.key,
            type: PRINT_FILE_METAFIELD.type,
            value: JSON.stringify(
              mergePrintFileUrls(
                current?.order?.metafield?.value,
                list.map((item) => item.printFileUrl),
              ),
            ),
          },
        ],
      },
    );

    const errors = userErrors(set?.metafieldsSet);
    if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));

    return { ok: true };
  } catch (error) {
    console.error("[print-file] could not publish to the Shopify order:", error.message);

    return { ok: false, error: error.message };
  }
}
