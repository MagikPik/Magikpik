/**
 * Opening a customer's photo on the server, and describing why a phone could
 * not. SERVER ONLY. Kept apart from the request handling so it can be tested
 * without a database.
 */

import sharp from "sharp";

export const MAX_BYTES = 30 * 1024 * 1024;
const MAX_EDGE = 3000;

/** @returns {Promise<{ok: boolean, image?: string, error?: string}>} */
export async function preparePhoto(buffer) {
  if (!buffer?.length) return { ok: false, error: "empty" };
  if (buffer.length > MAX_BYTES) return { ok: false, error: "too-large" };

  try {
    const jpeg = await sharp(buffer)
      // A phone records which way up it was held rather than turning the photo.
      .rotate()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 92 })
      .toBuffer();

    return { ok: true, image: `data:image/jpeg;base64,${jpeg.toString("base64")}` };
  } catch {
    return { ok: false, error: "unreadable" };
  }
}

/** Technical details only, short and on one line: this comes from a browser. */
export function describeReport(body) {
  const clean = (value, length) =>
    String(value ?? "").replace(/[^\x20-\x7e]/g, " ").slice(0, length);

  return [
    `outcome=${clean(body?.outcome, 12)}`,
    `ref=${clean(body?.reference, 60)}`,
    `ms=${Number(body?.ms) || 0}`,
    `bytes=${Number(body?.bytes) || 0}`,
    `type=${clean(body?.type, 30)}`,
    `worker=${Boolean(body?.worker)}`,
    `browser=${clean(body?.browser, 200)}`,
  ].join(" ");
}
