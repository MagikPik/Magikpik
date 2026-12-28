/**
 * The customer's photo, opened here when their phone cannot open it.
 *
 * SERVER ONLY.
 *
 * Some iPhones hand the page a photo and then never let the page read it. The
 * Customize page tries every way a browser has; this is the last one, where
 * the file is posted as it is and comes back as a picture the page can use.
 * Nothing is stored.
 */

import { authenticateStorefrontRequest, storefrontJson } from "./app-proxy.server.js";
import { MAX_BYTES, describeReport, preparePhoto } from "./photo-prepare.server.js";

/**
 * POST a photo as multipart "photo" → { ok, image }.
 * POST JSON → a note of which ways of reading a photo failed on that phone.
 */
export async function storefrontPhotoAction({ request }) {
  if (request.method !== "POST") {
    return storefrontJson({ ok: false, error: "method" }, { status: 405 });
  }

  const auth = await authenticateStorefrontRequest(request);

  if (!auth.ok) {
    return storefrontJson({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  if (Number(request.headers.get("content-length")) > MAX_BYTES + 1024 * 1024) {
    return storefrontJson({ ok: false, error: "too-large" });
  }

  try {
    if ((request.headers.get("content-type") || "").includes("application/json")) {
      console.log(`[photo] ${describeReport(await request.json())}`);
      return storefrontJson({ ok: true });
    }

    const photo = (await request.formData()).get("photo");
    const buffer =
      photo && typeof photo !== "string" ? Buffer.from(await photo.arrayBuffer()) : null;
    const result = await preparePhoto(buffer);

    console.log(`[photo] opened on the server: ${result.ok ? "yes" : result.error}, ${buffer?.length || 0} bytes`);

    return storefrontJson(result);
  } catch (error) {
    console.error("[photo] request could not be read:", error?.message);
    return storefrontJson({ ok: false, error: "unreadable" });
  }
}
