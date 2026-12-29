/**
 * One-off: keep a copy of the print settings the live designs have now.
 *
 *   node scripts/remember-print-layouts.mjs --env .env.live            # dry run
 *   node scripts/remember-print-layouts.mjs --env .env.live --write    # write
 *
 * Run once, after the PrintLayout table exists. Later restores keep their own
 * copy (apply-gelato-print-layouts.mjs). Each design is dated by the restore
 * that last wrote it (design-backups/print-layouts-before-<time>.json); one
 * edited in Gelato since then is reported and skipped.
 */

import fs from "node:fs";
import path from "node:path";

import dotenv from "dotenv";

const args = process.argv.slice(2);
const write = args.includes("--write");
const envIndex = args.indexOf("--env");

dotenv.config({ path: ".env" });
if (envIndex >= 0) dotenv.config({ path: args[envIndex + 1], override: true });

const { PrismaClient } = await import("@prisma/client");
const { getGelatoTemplateDetail } = await import("../app/lib/gelato-catalog.server.js");
const { rememberPrintLayout } = await import("../app/lib/print-layout-store.server.js");
const { missingPrintSettings } = await import("../app/lib/print-readiness.js");

const DIR = path.resolve("design-backups");
const restoredAt = new Map();

for (const file of fs.readdirSync(DIR).filter((name) => name.startsWith("print-layouts-before-")).sort()) {
  const [, day, h, m, s, ms] = file.match(/before-(.{10})T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/);
  const time = `${day}T${h}:${m}:${s}.${ms}Z`;

  for (const row of JSON.parse(fs.readFileSync(path.join(DIR, file), "utf8"))) restoredAt.set(row.id, time);
}

const prisma = new PrismaClient();
let kept = 0;

try {
  const rows = await prisma.productMapping.findMany({
    where: { status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
  });

  for (const row of rows) {
    const designedAt = restoredAt.get(row.id);
    let reason = "";

    if (missingPrintSettings(row)) reason = "has no print settings";
    else if (!designedAt) reason = "was not written by a restore, so its age is unknown";
    else {
      const editedAt = (await getGelatoTemplateDetail(row.gelatoTemplateId)).raw?.updatedAt;
      if (!(Date.parse(editedAt) <= Date.parse(designedAt))) reason = `was edited in Gelato on ${editedAt}`;
    }

    if (reason) {
      console.log(`- skipped: ${row.shopifyProductTitle} ${reason}`);
      continue;
    }

    if (write) {
      await rememberPrintLayout(prisma, { ...row, designedAt });
    }
    kept += 1;
  }

  console.log(`${kept} of ${rows.length} active designs ${write ? "kept" : "would be kept (dry run)"}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
