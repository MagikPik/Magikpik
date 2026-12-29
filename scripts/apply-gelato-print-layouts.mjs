/**
 * Write designs' print layouts from the client's Gelato design export.
 *
 * Reads the saved Gelato designs (design-backups/gelato-export), converts each
 * named template with convertGelatoDesign, and writes the result onto the
 * matching product mappings. Only `layer.print` and `printFileRequirements`
 * change; storefront positions, wording and every other field stay as they
 * are, and the script checks that before and after writing.
 *
 *   node scripts/apply-gelato-print-layouts.mjs 40739d15 3d489f09            # dry run
 *   node scripts/apply-gelato-print-layouts.mjs 40739d15 3d489f09 --write    # write
 *
 * Templates are named by their Gelato template id (a prefix is enough).
 * Environment: DATABASE_URL for the database; S3_* for the bucket the logos
 * are uploaded to. `--env <file>` loads one more env file over `.env`
 * (e.g. `--env .env.live`).
 *
 * Writing:
 *   - refuses any design the converter cannot place completely;
 *   - uploads each logo once, from the export's assets folder, at full size;
 *   - saves every row it is about to change to design-backups/ first;
 *   - re-reads each row afterwards and fails loudly if it differs.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import dotenv from "dotenv";

const args = process.argv.slice(2);
const write = args.includes("--write");
const envIndex = args.indexOf("--env");
const envFile = envIndex >= 0 ? args[envIndex + 1] : null;
const prefixes = args.filter((arg, i) => !arg.startsWith("--") && !(envIndex >= 0 && i === envIndex + 1));

dotenv.config({ path: ".env" });
if (envFile) dotenv.config({ path: envFile, override: true });

const { PrismaClient } = await import("@prisma/client");
const { convertGelatoDesign } = await import("../app/lib/gelato-print-layout.js");
const { normalizeLayers } = await import("../app/lib/layers.js");
const { rememberPrintLayout } = await import("../app/lib/print-layout-store.server.js");

const EXPORT_DIR = path.resolve("design-backups", "gelato-export");
const exported = JSON.parse(
  fs.readFileSync(path.join(EXPORT_DIR, "magikpik-gelato-designs.json"), "utf8"),
);

// When each design was read, which decides whether it can be reused later.
const dated = (saved) =>
  (saved.templates || []).map((template) => ({ ...template, exportedAt: saved.exportedAt }));
exported.templates = dated(exported);

// The card designs, exported on their own (magikpik-gelato-cards.json).
const CARDS_FILE = path.join(EXPORT_DIR, "magikpik-gelato-cards.json");
if (fs.existsSync(CARDS_FILE)) {
  exported.templates.push(...dated(JSON.parse(fs.readFileSync(CARDS_FILE, "utf8"))));
}

// Designs saved one per file (magikpik-template-<id>.json) where the bulk
// export could not read them; the file name carries the template id prefix.
for (const file of fs.readdirSync(EXPORT_DIR).filter((name) => /^magikpik-template-\w+\.json$/.test(name))) {
  const saved = JSON.parse(fs.readFileSync(path.join(EXPORT_DIR, file), "utf8"));
  const prefix = file.slice("magikpik-template-".length, -".json".length);
  const variants = (saved.designs || []).filter((d) => d.design?.structure);
  const index = exported.templates.findIndex((t) => t.templateId.startsWith(prefix));
  const entry = { templateId: saved.templateId || prefix, title: `template ${prefix}`, variants, exportedAt: saved.exportedAt };

  if (index >= 0 && !exported.templates[index].variants?.[0]?.design?.structure) {
    exported.templates[index] = { ...exported.templates[index], variants, exportedAt: saved.exportedAt };
  } else if (index < 0) {
    exported.templates.push(entry);
  }
}

// Later exports (magikpik-gelato-designs-<label>.json) replace older copies of
// the same design; the newest export wins.
const laterExports = fs
  .readdirSync(EXPORT_DIR)
  .filter((name) => /^magikpik-gelato-designs-.+\.json$/.test(name))
  .map((name) => JSON.parse(fs.readFileSync(path.join(EXPORT_DIR, name), "utf8")))
  .sort((a, b) => String(a.exportedAt).localeCompare(String(b.exportedAt)));

for (const template of laterExports.flatMap(dated)) {
  if (!template.variants?.[0]?.design?.structure) continue;
  const index = exported.templates.findIndex((t) => template.templateId.startsWith(t.templateId));
  if (index >= 0) exported.templates[index] = template;
  else exported.templates.push(template);
}

if (prefixes.length === 0) {
  console.error("Name at least one Gelato template id.");
  process.exit(1);
}

/**
 * Equal, allowing for the last digit Postgres drops when it stores a JSON
 * number (…3333 back for …33334): far below anything that reaches the print.
 */
function sameValue(a, b) {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameValue(a[key], b[key]));
  }
  return a === b;
}

/** A layer without its print placement: what must never change. */
const storefront = ({ print, ...rest }) => rest;

const prisma = new PrismaClient();
const uploaded = new Map();
let failed = false;

/**
 * A picture as Gelato shows it: trimmed to its box, and stretched to fill it
 * when its own shape differs by more than rounding (2%).
 */
async function gelatoPicture(buffer, { crop, aspect } = {}) {
  const { default: sharp } = await import("sharp");
  const meta = await sharp(buffer).metadata();
  const part = crop || { x: 0, y: 0, width: 1, height: 1 };
  const stretched =
    aspect > 0 &&
    Math.abs((part.width * meta.width) / (part.height * meta.height) / aspect - 1) > 0.02;

  if (!crop && !stretched) return buffer;

  const picture = crop ? await cutPicture(sharp, buffer, meta, crop) : buffer;
  if (!stretched) return picture;

  const { height } = await sharp(picture).metadata();
  return sharp(picture)
    .resize(Math.max(1, Math.round(height * aspect)), height, { fit: "fill" })
    .png()
    .toBuffer();
}

function cutPicture(sharp, buffer, { width, height }, crop) {
  const left = Math.min(width - 1, Math.round(crop.x * width));
  const top = Math.min(height - 1, Math.round(crop.y * height));

  return sharp(buffer)
    .extract({
      left,
      top,
      width: Math.max(1, Math.min(width - left, Math.round(crop.width * width))),
      height: Math.max(1, Math.min(height - top, Math.round(crop.height * height))),
    })
    .png()
    .toBuffer();
}

async function logoKey(imageId, shop, shape) {
  const cacheKey = JSON.stringify([imageId, shape]);
  if (uploaded.has(cacheKey)) return uploaded.get(cacheKey);

  const file = fs.readdirSync(path.join(EXPORT_DIR, "assets")).find((name) => name.startsWith(imageId));
  if (!file) throw new Error(`Logo ${imageId} is not in the export's assets folder.`);

  const { storeAsset } = await import("../app/lib/storage.server.js");
  const key = await storeAsset(await gelatoPicture(fs.readFileSync(path.join(EXPORT_DIR, "assets", file)), shape), {
    mimeType: "image/png",
    prefix: `layers/${shop.replace(/\./g, "_")}`,
  });

  uploaded.set(cacheKey, key);
  return key;
}

try {
  const plans = [];

  for (const prefix of prefixes) {
    const template = exported.templates.find((t) => t.templateId.startsWith(prefix));
    if (!template) throw new Error(`No exported Gelato design for template ${prefix}.`);
    if (!template.variants?.[0]?.design?.structure) {
      throw new Error(`The export holds no design for ${template.title || prefix} (${template.error || "no variants"}).`);
    }

    // All colour variants share one layout (checked); the first is the design.
    const page = JSON.parse(template.variants[0].design.structure).spreads[0].pages[0];
    const rows = await prisma.productMapping.findMany({
      where: { gelatoTemplateId: { startsWith: template.templateId } },
    });

    if (rows.length === 0) {
      console.log(`- ${template.title}: no product uses this template, skipped`);
      continue;
    }

    for (const row of rows) {
      const layers = normalizeLayers(row.layers);
      const { layers: next, printFileRequirements, report } = convertGelatoDesign(
        page.groups.media,
        layers,
        { sheetMm: { width: page.width, height: page.height } },
      );

      if (!report.ok) {
        failed = true;
        console.log(`✗ ${template.title} (${row.id}) cannot be placed completely:`, JSON.stringify(report));
        continue;
      }

      plans.push({ template, row, layers, next, printFileRequirements, report });
      console.log(
        `✓ ${template.title} (${row.id}): ${report.matched.length} layers placed, ` +
          `${report.logos.length} logo(s)` +
          (report.added.length ? `, adds print-only ${report.added.join(", ")}` : "") +
          `, sheet ${printFileRequirements}` +
          (row.printFileRequirements && row.printFileRequirements !== printFileRequirements
            ? ` (was ${row.printFileRequirements})`
            : ""),
      );
    }
  }

  if (failed) throw new Error("Nothing written: at least one design cannot be placed completely.");
  if (!write) {
    console.log("\nDry run. Add --write to write these layouts.");
  } else if (plans.length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = path.resolve("design-backups", `print-layouts-before-${stamp}.json`);
    fs.writeFileSync(
      backup,
      JSON.stringify(
        plans.map(({ row }) => ({ id: row.id, printFileRequirements: row.printFileRequirements, layers: row.layers })),
        null,
        1,
      ),
    );
    console.log(`\nBacked up ${plans.length} design(s) to ${backup}`);

    for (const plan of plans) {
      const logos = Object.fromEntries(
        await Promise.all(
          plan.report.logos.map(async ({ layerName, imageId, crop, aspect }) => [
            layerName,
            await logoKey(imageId, plan.row.shop, { crop, aspect }),
          ]),
        ),
      );
      const layers = plan.next.map((layer) =>
        logos[layer.name] ? { ...layer, print: { ...layer.print, imageKey: logos[layer.name] } } : layer,
      );

      // Storefront fields are what the converter was given, byte for byte;
      // the only new layers are the print-only pictures it reported adding,
      // with nothing for the storefront to draw.
      const kept = layers.slice(0, plan.layers.length);
      const added = layers.slice(plan.layers.length);
      if (
        !isDeepStrictEqual(kept.map(storefront), plan.layers.map(storefront)) ||
        !isDeepStrictEqual(added.map((l) => l.name), plan.report.added) ||
        added.some((l) => l.imageKey || l.editable !== false || !l.print?.imageKey)
      ) {
        throw new Error(`${plan.row.id}: storefront fields would change; nothing more written.`);
      }

      await prisma.productMapping.update({
        where: { id: plan.row.id },
        data: { layers, printFileRequirements: plan.printFileRequirements },
      });

      const after = await prisma.productMapping.findUnique({ where: { id: plan.row.id } });
      const same =
        after.printFileRequirements === plan.printFileRequirements &&
        sameValue(normalizeLayers(after.layers), normalizeLayers(layers));

      if (!same) throw new Error(`${plan.row.id}: re-read does not match what was written.`);

      // Kept per design too, so re-creating the product does not lose it.
      if (plan.template.exportedAt) {
        await rememberPrintLayout(prisma, {
          shop: plan.row.shop,
          gelatoTemplateId: plan.row.gelatoTemplateId,
          layers,
          printFileRequirements: plan.printFileRequirements,
          designedAt: plan.template.exportedAt,
        });
      }
      console.log(`  written and verified: ${plan.template.title} (${plan.row.id})`);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
