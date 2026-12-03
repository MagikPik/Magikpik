import { authenticate } from "../shopify.server";
import { refreshModelsForShop } from "../lib/model-catalog.server";

/**
 * POST /app/api/models-refresh
 *
 * Admin-only. Asks Google which image models the key can use and adds any the
 * shop is missing, so a newly released model can be chosen without a deploy.
 *
 * A POST because it writes; the design form calls it through a fetcher, which
 * re-runs that page's loader afterwards and so refills the model dropdown.
 */
export async function action({ request }) {
  const { session } = await authenticate.admin(request);

  try {
    const { added, available } = await refreshModelsForShop(session.shop);

    return Response.json({ ok: true, added, available });
  } catch (error) {
    console.error("[app.api.models-refresh]", error);

    return Response.json(
      {
        ok: false,
        error: error.message || "The model list could not be loaded from Google.",
      },
      { status: 502 },
    );
  }
}
