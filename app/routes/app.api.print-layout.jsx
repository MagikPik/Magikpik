import prisma from "../db.server";
import { listPrintLayoutSources, previewPrintLayout } from "../lib/print-layout-preview.server";
import { missingPrintSettings } from "../lib/print-readiness";
import { authenticate } from "../shopify.server";

const MAX_BODY = 500_000;

/** GET /app/api/print-layout: the designs whose print layout can be copied. */
export async function loader({ request }) {
  const { session } = await authenticate.admin(request);
  const sources = await listPrintLayoutSources(session.shop, { db: prisma, missing: missingPrintSettings });

  return Response.json({ ok: true, sources });
}

/** POST /app/api/print-layout: draw the print file of an unsaved design. */
export async function action({ request }) {
  const { session } = await authenticate.admin(request);

  let design;

  try {
    const body = await request.text();
    if (body.length > MAX_BODY) throw new Error("too large");
    design = JSON.parse(body);
  } catch {
    return Response.json({ ok: false, error: "The design could not be read." }, { status: 400 });
  }

  try {
    const { layers, printFileRequirements, backgroundImageKey, aspectRatio } = design || {};
    const result = await previewPrintLayout({
      shop: session.shop,
      layers,
      printFileRequirements,
      backgroundImageKey,
      aspectRatio,
    });

    return Response.json(result, { status: result.ok ? 200 : 422 });
  } catch (error) {
    console.error("[print-layout] preview failed:", error);
    return Response.json({ ok: false, error: "The print file could not be drawn. Try again." }, { status: 500 });
  }
}
