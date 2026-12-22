import test from "node:test";
import assert from "node:assert/strict";

import sharp from "sharp";

const { composePrintFile } = await import("../app/lib/print-file.server.js");
const { printsInside } = await import("../app/lib/folded-card.js");

/**
 * A folded card prints on both sides of the sheet: the outside spread (back
 * and front) and the inside. MagikPik's cards are blank inside, so with the
 * outside the print file step stores a plain white inside page, the same size,
 * for Gelato's "inside" print area.
 */

const CARD = "pack_of_folded_cards_qt_10_pcs_pf_a6_upt_300-gsm-110lb-uncoated_cl_4-4_ft_crease-ver_ct_none_prt_none_sft_none_ver";
const MUG = "mug_product_msz_11-oz_mmat_ceramic-white_cl_4-0";

test("folded cards are told apart by their product", () => {
  assert.equal(printsInside(CARD), true);
  assert.equal(printsInside(MUG), false);
  assert.equal(printsInside(""), false);
});

async function compose(gelatoProductUid, printFileRequirements) {
  const stored = [];
  const art = await sharp({ create: { width: 200, height: 300, channels: 3, background: "#00f" } }).png().toBuffer();
  const result = await composePrintFile(
    {
      shop: "s",
      artworkBuffer: art,
      textValues: {},
      mapping: {
        gelatoProductUid,
        printFileRequirements,
        layers: [{ type: "image", name: "Client image", editable: true, print: { x: 0.5, y: 0, width: 0.5, height: 1 } }],
      },
    },
    {
      store: async (buffer, options) => {
        stored.push({ meta: await sharp(buffer).metadata(), stats: await sharp(buffer).stats(), options });
        return `printfiles/s/${stored.length}.png`;
      },
      env: { PRINT_FILE_SLOTS: "true" },
    },
  );
  return { result, stored };
}

test("a folded card's print file comes with a blank inside page of the same size", async () => {
  const { result, stored } = await compose(CARD, "218x156mm");

  assert.equal(result.ok, true);
  assert.equal(result.key, "printfiles/s/1.png");
  assert.equal(result.insideKey, "printfiles/s/2.png");
  assert.equal(stored.length, 2);

  const [outside, inside] = stored;
  assert.equal(inside.meta.width, outside.meta.width);
  assert.equal(inside.meta.height, outside.meta.height);
  assert.equal(inside.meta.density, outside.meta.density);
  // White all over.
  assert.ok(inside.stats.channels.slice(0, 3).every((c) => c.min === 255));
  assert.equal(inside.options.prefix, outside.options.prefix);
});

test("a mug's print file has no inside page", async () => {
  const { result, stored } = await compose(MUG, "204x100mm");

  assert.equal(result.ok, true);
  assert.equal(result.insideKey, undefined);
  assert.equal(stored.length, 1);
});
