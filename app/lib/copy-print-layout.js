/**
 * Give a new design the print layout of one that already prints correctly.
 *
 * Gelato's API does not say where a design's layers sit, so a new design has
 * no print settings. Many designs share a layout, though: this puts the places
 * of an existing design's layers onto the new design's layers.
 *
 * What is copied is where things go and how text is set. The new design keeps
 * its own layers, names and wording: fixed wording is stored with the print
 * settings, and a "World's Best Dad" copied from another mug must never print.
 *
 * Pure: the admin page works everything out with it before anything is saved.
 */

import { LAYER_TYPES, isFixedGelatoName, normalizeLayers } from "./layers.js";
import { toTrimmedString } from "./normalize.js";
import { BLEED_MM, SAFE_AREA_MM, hasPrintArea, resolvePrintGeometry } from "./print-geometry.js";

/** How far a photo box may be from Gelato's size before it is reported. */
const SIZE_TOLERANCE_MM = 1;

const squash = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The same item sold in another colour prints on the same sheet. */
export function productFamily(productUid) {
  return toTrimmedString(productUid).toLowerCase().split("_mmat_")[0];
}

/** What a layer is on the print: these are never swapped for one another. */
export function layerRole(layer) {
  if (layer.type === LAYER_TYPES.TEXT) return layer.editable === false ? "wording" : "name";

  return layer.editable === false || isFixedGelatoName(layer.name) || layer.imageKey || layer.print?.imageKey
    ? "picture"
    : "photo";
}

/** "Client image (L)", "Image Left" and "Image (left)" are the same place. */
function nameKey(name) {
  return squash(name)
    .replace(/\(fixed\)/g, "")
    .replace(/\.(png|jpe?g|webp)$/, "")
    .replace(/[()]/g, " ")
    .replace(/\b(client|customer)\b/g, "")
    .replace(/\bl\b/g, "left")
    .replace(/\br\b/g, "right")
    .replace(/\s+/g, " ")
    .trim();
}

/** Which side or row a name states, or "". */
function sideOf(name) {
  return nameKey(name).match(/\b(left|right|top|bottom|1|2)\b/)?.[1] || "";
}

/** What a fixed picture shows, or "". */
function pictureKind(name) {
  return squash(name).match(/logo|background|laurel|separator|sign/)?.[0] || "";
}

/**
 * Pair the new design's layers with the ones they take their place from.
 *
 * Certain matches first; a pair is only assumed when exactly one of its kind
 * is left on each side. Anything else is left for the merchant to choose.
 *
 * @returns {Record<string, string>} new layer name -> source layer name or ""
 */
export function suggestPairs(layers, sourceLayers) {
  const target = normalizeLayers(layers);
  const source = normalizeLayers(sourceLayers).filter((layer) => layer.print);
  const pairs = Object.fromEntries(target.map((layer) => [layer.name, ""]));
  const used = new Set();

  const pairWhere = (same) => {
    for (const layer of target.filter((l) => !pairs[l.name])) {
      const hits = source.filter(
        (s) => !used.has(s.name) && layerRole(s) === layerRole(layer) && same(layer, s),
      );

      if (hits.length === 1) {
        pairs[layer.name] = hits[0].name;
        used.add(hits[0].name);
      }
    }
  };

  pairWhere((a, b) => a.name === b.name);
  pairWhere((a, b) => nameKey(a.name) === nameKey(b.name));
  pairWhere((a, b) => a.type === LAYER_TYPES.TEXT && squash(a.text.content) !== "" && squash(a.text.content) === squash(b.text.content));
  pairWhere((a, b) => sideOf(a.name) !== "" && sideOf(a.name) === sideOf(b.name) && layerRole(a) !== "wording");
  pairWhere((a, b) => pictureKind(a.name) !== "" && pictureKind(a.name) === pictureKind(b.name));

  for (const role of ["photo", "name", "wording", "picture"]) {
    const ours = target.filter((l) => layerRole(l) === role && !pairs[l.name]);
    const theirs = source.filter((l) => layerRole(l) === role && !used.has(l.name));

    if (ours.length === 1 && theirs.length === 1) {
      const kinds = [pictureKind(ours[0].name), pictureKind(theirs[0].name)];
      // A logo is not a background, however few of each are left.
      if (role === "picture" && kinds[0] !== kinds[1]) continue;
      // Nor is a left photo a right one.
      const sides = [sideOf(ours[0].name), sideOf(theirs[0].name)];
      if (sides[0] && sides[1] && sides[0] !== sides[1]) continue;

      pairs[ours[0].name] = theirs[0].name;
      used.add(theirs[0].name);
    }
  }

  return pairs;
}

/**
 * The new design with the paired layers' print places.
 *
 * @returns {{ layers: object[], printFileRequirements: string,
 *   unplaced: string[], unused: string[], pictures: string[] }}
 *   unplaced: layers with no place, so the design is not ready;
 *   unused: source layers the new design has nothing for;
 *   pictures: fixed pictures now showing the source design's image.
 */
export function copyPrintLayout({ layers, source, pairs }) {
  const from = new Map(normalizeLayers(source?.layers).map((layer) => [layer.name, layer]));
  const unplaced = [];
  const pictures = [];
  const taken = new Set();

  const next = normalizeLayers(layers).map((layer) => {
    const { print: previous, ...rest } = layer; // eslint-disable-line no-unused-vars
    const origin = from.get(pairs?.[layer.name]);

    if (!origin?.print || layerRole(origin) !== layerRole(layer)) {
      unplaced.push(layer.name);
      return rest;
    }

    taken.add(origin.name);
    const print = structuredClone(origin.print);

    if (layer.type === LAYER_TYPES.TEXT && print.text) {
      const own = layer.text?.content || "";
      const sameWords = squash(print.text.content) === squash(own);

      // Kept only when it is this design's wording too: the source's copy also
      // carries the blank lines that set its height.
      if (layer.editable !== false || !sameWords) delete print.text.content;
    }

    if (layer.type === LAYER_TYPES.IMAGE && print.imageKey) {
      if (layer.imageKey) delete print.imageKey;
      else pictures.push(layer.name);
    }

    return { ...rest, print };
  });

  return {
    layers: normalizeLayers(next),
    printFileRequirements: toTrimmedString(source?.printFileRequirements),
    unplaced,
    unused: [...from.keys()].filter((name) => !taken.has(name)),
    pictures,
  };
}

/**
 * Photo boxes whose printed size is not the size Gelato gives for them.
 *
 * The one part of the layout Gelato's API does state, and the photo is what
 * most of the print is: a difference means the layout is another design's.
 *
 * @returns {{ name: string, gelato: string, print: string }[]}
 */
export function photoSizeDifferences(layers, placeholders, printFileRequirements) {
  const sheet = resolvePrintGeometry({ printFileRequirements });
  if (!hasPrintArea(sheet)) return [];

  const inset = (BLEED_MM + SAFE_AREA_MM) * 2;
  const mm = (box) => [box.width * (sheet.widthMm - inset), box.height * (sheet.heightMm - inset)];
  const say = ([width, height]) => `${Math.round(width)} x ${Math.round(height)} mm`;
  const byName = new Map((placeholders || []).map((p) => [p?.name, p]));

  return normalizeLayers(layers).flatMap((layer) => {
    const size = byName.get(layer.name);
    if (!layer.print || layerRole(layer) !== "photo" || !(size?.width > 0) || !(size?.height > 0)) return [];

    const boxes = [layer.print, ...(layer.print.repeat || [])].map(mm);
    const near = ([width, height]) =>
      Math.abs(width - size.width) <= SIZE_TOLERANCE_MM && Math.abs(height - size.height) <= SIZE_TOLERANCE_MM;

    return boxes.some(near)
      ? []
      : [{ name: layer.name, gelato: say([size.width, size.height]), print: say(boxes[0]) }];
  });
}

/**
 * The designs worth copying from, best first.
 *
 * Only designs printed on the same product. `fits` means every layer finds a
 * place and every photo box is the size Gelato gives.
 */
export function rankSources({ layers, placeholders, gelatoProductUid }, sources) {
  const family = productFamily(gelatoProductUid);
  if (!family) return [];

  return (sources || [])
    .filter((source) => productFamily(source.gelatoProductUid) === family)
    .map((source) => {
      const pairs = suggestPairs(layers, source.layers);
      const copied = copyPrintLayout({ layers, source, pairs });
      const sizes = photoSizeDifferences(copied.layers, placeholders, copied.printFileRequirements);
      const misses = copied.unplaced.length + sizes.length;

      return { source, pairs, misses, unused: copied.unused.length, fits: misses === 0 && copied.unused.length === 0 };
    })
    .sort((a, b) => a.misses - b.misses || a.unused - b.unused || a.source.title.localeCompare(b.source.title));
}
