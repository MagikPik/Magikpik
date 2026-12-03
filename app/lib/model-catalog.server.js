/**
 * Bring a shop's model list up to date with what Google offers.
 *
 * SERVER ONLY.
 *
 * Models used to reach the `AiModel` table by hand, so a model Google released
 * could not be chosen until a developer added a row. This asks Google what the
 * key can use and adds whatever is missing.
 */

import prisma from "../db.server.js";
import { getGeminiConfig } from "./env.server.js";
import { missingModels, pickImageModels } from "./model-catalog.js";

const LIST_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";

/** Generous for a metadata call, short enough that the admin is not left waiting. */
const LIST_TIMEOUT_MS = 15000;

/** A runaway `nextPageToken` must not loop forever. The real list is one page. */
const MAX_PAGES = 10;

/** Every model the configured key can see, across all pages. */
export async function fetchGoogleModels() {
  const { apiKey } = getGeminiConfig();

  const models = [];
  let pageToken = "";

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(LIST_MODELS_URL);

    url.searchParams.set("pageSize", "1000");

    if (pageToken) url.searchParams.set("pageToken", pageToken);

    // The key goes in a header, never the query string, so it cannot end up in
    // a request log.
    const response = await fetch(url, {
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Google returned HTTP ${response.status} for the model list.`);
    }

    const payload = await response.json();

    models.push(...(Array.isArray(payload?.models) ? payload.models : []));

    pageToken = payload?.nextPageToken || "";

    if (!pageToken) break;
  }

  return models;
}

/**
 * Add any image model Google offers that this shop does not have.
 *
 * New rows arrive enabled and with no rate. Enabled is safe because a model
 * runs only once a design is pointed at it; no rate is deliberate, because the
 * list carries no pricing and an invented figure would be worse than the
 * "no rate set" the admin already shows.
 *
 * @returns {Promise<{ added: Array<{ modelKey: string, name: string }>,
 *                     available: number }>}
 */
export async function refreshModelsForShop(shop) {
  const catalog = pickImageModels(await fetchGoogleModels());

  const existing = await prisma.aiModel.findMany({
    where: { shop },
    select: { modelKey: true },
  });

  const added = [];

  for (const model of missingModels(
    catalog,
    existing.map((row) => row.modelKey),
  )) {
    try {
      await prisma.aiModel.create({
        data: {
          shop,
          provider: "GOOGLE_GEMINI",
          name: model.name,
          modelKey: model.modelKey,
          enabled: true,
        },
      });

      added.push(model);
    } catch (error) {
      // Two admins pressing Refresh together: the second insert trips the
      // (shop, modelKey) unique index. The row exists, which is the goal.
      if (error?.code !== "P2002") throw error;
    }
  }

  return { added, available: catalog.length };
}
