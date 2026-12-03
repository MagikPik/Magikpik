/**
 * Which of Google's models can be offered as an image model.
 *
 * Client-safe and pure: it only reads the payload `ListModels` returns, so the
 * rules can be tested without a network call or a database.
 *
 * WHY THIS IS A FILTER AND NOT A FLAG
 * -----------------------------------
 * `ListModels` returns every model on the key — 67 when this was written, 8 of
 * them image models — and nothing in a row says "this one draws". The fields
 * are name, displayName, token limits and `supportedGenerationMethods`, and a
 * chat model and an image model both list `generateContent`.
 *
 * So the name is the only signal there is. Every image model Google has
 * published through this API carries "image" in its id or "Banana" in its
 * display name:
 *
 *   models/gemini-2.5-flash-image     Nano Banana
 *   models/gemini-3.1-flash-image     Nano Banana 2
 *   models/gemini-3-pro-image         Nano Banana Pro
 *   models/gemini-nano-banana-2.1     Nano Banana 2.1
 *
 * A future model named some other way will not be picked up. That is the
 * honest limit of "future proof" here, and it fails safe: the model is merely
 * absent from the list, not offered and broken.
 */

import { asArray, toTrimmedString } from "./normalize.js";

const IMAGE_MODEL_PATTERN = /image|banana/i;

/** The method the app calls. Imagen models only offer `predict` and are out. */
const REQUIRED_METHOD = "generateContent";

function isPreview(modelKey) {
  return /preview/i.test(modelKey);
}

/**
 * Of several ids for the same model, the one to store.
 *
 * Google lists one model under up to three ids — Nano Banana Pro arrives as
 * `gemini-3-pro-image`, `gemini-3-pro-image-preview` and
 * `nano-banana-pro-preview`. Offering all three would put the same model in
 * the dropdown three times, two of them aliases Google retires once a model is
 * generally available.
 *
 * Stable beats preview, then `gemini-` beats a nickname, then shortest.
 */
function preferred(a, b) {
  if (isPreview(a) !== isPreview(b)) return isPreview(a) ? b : a;

  const aGemini = a.startsWith("gemini-");
  const bGemini = b.startsWith("gemini-");

  if (aGemini !== bGemini) return aGemini ? a : b;

  if (a.length !== b.length) return a.length < b.length ? a : b;

  return a < b ? a : b;
}

/**
 * Reduce a `ListModels` payload to the image models worth offering.
 *
 * A model that exists only as a preview is kept: that is how a new model first
 * appears, and it is exactly the one a merchant asking for "the new one" means.
 *
 * @param {Array<object>} models `models` from the ListModels response
 * @returns {Array<{ modelKey: string, name: string }>} sorted by name
 */
export function pickImageModels(models) {
  const byName = new Map();

  for (const model of asArray(models)) {
    const modelKey = toTrimmedString(model?.name).replace(/^models\//, "");
    const displayName = toTrimmedString(model?.displayName);

    if (!modelKey) continue;

    if (!asArray(model?.supportedGenerationMethods).includes(REQUIRED_METHOD)) {
      continue;
    }

    if (!IMAGE_MODEL_PATTERN.test(modelKey) && !IMAGE_MODEL_PATTERN.test(displayName)) {
      continue;
    }

    const name = displayName || modelKey;
    const current = byName.get(name);

    byName.set(name, current ? preferred(current, modelKey) : modelKey);
  }

  return [...byName.entries()]
    .map(([name, modelKey]) => ({ modelKey, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The models from a catalog that a shop does not have yet.
 *
 * Existing rows are never touched — not renamed, not re-enabled, not re-priced.
 * A merchant who switched a model off or set its rate must not find that undone
 * by pressing Refresh.
 */
export function missingModels(catalog, existingModelKeys) {
  const have = new Set(asArray(existingModelKeys).map((key) => toTrimmedString(key)));

  return asArray(catalog).filter((model) => !have.has(model.modelKey));
}
