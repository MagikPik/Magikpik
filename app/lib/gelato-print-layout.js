/**
 * A design's print layout, read from the client's own Gelato design.
 *
 * Gelato's API does not expose where layers sit, but its design editor's saved
 * structure does (exported per template, in mm on the print sheet). Converting
 * that into each layer's `print` placement makes the print file this app builds
 * match the design the client drew in Gelato: same boxes, same typefaces, same
 * fixed wording. Text is set with the outline engine (text-outline.server.js),
 * which reproduces Gelato's own text layout.
 *
 * Pure: no storage, no database. Only `layer.print` is written; the storefront
 * fields of every layer are returned exactly as they came in.
 */

import { normalizeLayer } from "./layers.js";
import { BLEED_MM, SAFE_AREA_MM } from "./print-geometry.js";

const PT_TO_MM = 25.4 / 72;

/** Gelato font name (or uploaded-font id prefix) -> file in assets/print-fonts. */
const GELATO_FONTS = [
  // Uploaded by the client; Gelato names them by id.
  ["custom-99af6641", "PlayfairDisplaySC-Black.ttf"],
  ["custom-0473c8c1", "Oswald-Variable-client.ttf"],
  ["custom-17f166ab", "Montserrat-SemiBold.ttf"],
  // Gelato's own library.
  ["Anton-Regular", "Anton-Regular.ttf"],
  ["Bangers-Regular", "Bangers-Regular.ttf"],
  ["Cinzel-Black", "Cinzel-Black.ttf"],
  ["Cinzel-Bold", "Cinzel-Bold.ttf"],
  ["Courgette-Regular", "Courgette-Regular.ttf"],
  ["FredokaOne-Regular", "FredokaOne-Regular.ttf"],
  ["LuckiestGuy-Regular", "LuckiestGuy-Regular.ttf"],
  ["Montserrat-Regular", "Montserrat-Regular.ttf"],
  ["Oswald-Regular", "Oswald-Regular.ttf"],
  ["PlayfairDisplay-Italic", "PlayfairDisplay-Italic.ttf"],
];

export function gelatoFontFile(fontFamily) {
  const name = String(fontFamily || "");
  const hit = GELATO_FONTS.find(([prefix]) =>
    prefix.startsWith("custom-") ? name.startsWith(prefix) : name === prefix,
  );

  return hit ? hit[1] : null;
}

/**
 * Gelato turns layers by 0-360 degrees; the layer format holds -180..180 and
 * clamps anything else, which would print a 270 degree turn upside down.
 */
function wrapAngle(degrees) {
  const r = Number(degrees) || 0;
  const wrapped = ((((r + 180) % 360) + 360) % 360) - 180;

  return wrapped === -180 ? 180 : wrapped;
}

const squash = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

const isLogo = (name) => /logo|\(fixed\)/i.test(String(name || ""));

/** Part of the design, not a photo slot: a logo, laurels, a background. */
const isFurniture = (name) => isLogo(name) || /background/i.test(String(name || ""));

const sameName = (a, b) => squash(a) === squash(b);

/** "top" before anything else before "bottom": how a design names its rows. */
const rowRank = (name) => (/top/i.test(name) ? 0 : /bottom/i.test(name) ? 2 : 1);

/**
 * @param {object[]} media   the page's `groups.media` from the Gelato design
 * @param {object[]} layers  the design's stored layers
 * @param {{ sheetMm?: { width: number, height: number } }} options
 * @returns {{ layers: object[], printFileRequirements: string, report: {
 *   ok: boolean, matched: [string, string][], unmatchedGelato: string[],
 *   unmatchedLayers: string[], missingFonts: string[],
 *   logos: { layerName: string, imageId: string, aspect: number,
 *     crop?: { x: number, y: number, width: number, height: number } }[] } }}
 */
export function convertGelatoDesign(media, layers, { sheetMm = { width: 204, height: 100 } } = {}) {
  const inset = BLEED_MM + SAFE_AREA_MM;
  const box = { width: sheetMm.width - inset * 2, height: sheetMm.height - inset * 2 };

  // Gelato turns a box about its top-left corner (x, y); the print turns it
  // about its centre. So the box is moved to where Gelato's turn puts its
  // centre: same place on the mug, same angle.
  const toBox = (m) => {
    const angle = wrapAngle(m.r);
    let { x, y } = m;

    if (angle) {
      const rad = (angle * Math.PI) / 180;
      const [hw, hh] = [m.width / 2, m.height / 2];
      x = m.x + hw * Math.cos(rad) - hh * Math.sin(rad) - hw;
      y = m.y + hw * Math.sin(rad) + hh * Math.cos(rad) - hh;
    }

    return {
      x: (x - inset) / box.width,
      y: (y - inset) / box.height,
      width: m.width / box.width,
      height: m.height / box.height,
      ...(angle ? { rotation: angle } : {}),
    };
  };

  const report = {
    ok: false,
    matched: [],
    unmatchedGelato: [],
    unmatchedLayers: [],
    missingFonts: [],
    logos: [],
    added: [],
  };

  const gelatoTexts = media.filter((m) => m.type === "text");
  const gelatoImages = media.filter((m) => m.type === "image");
  const assigned = new Map(); // layer name -> Gelato media[]
  const used = new Set();

  const claim = (layer, items) => {
    assigned.set(layer.name, items);
    items.forEach((item) => used.add(item));
    items.forEach((item) => report.matched.push([item.name, layer.name]));
  };

  const textLayers = layers.filter((layer) => layer.type === "text");
  const imageLayers = layers.filter((layer) => layer.type !== "text");

  // Text: by name, then by wording.
  for (const layer of textLayers) {
    const hit = gelatoTexts.find((m) => !used.has(m) && sameName(m.name, layer.name));
    if (hit) claim(layer, [hit]);
  }
  for (const layer of textLayers.filter((l) => !assigned.has(l.name))) {
    const wording = squash(layer.text?.content);
    const hits = gelatoTexts.filter((m) => !used.has(m) && wording && squash(m.extra?.text) === wording);
    if (hits.length === 1) claim(layer, hits);
  }

  // Customer text boxes renamed on one side ("Text" for "Name", "Name 1" and
  // "Name 2" for "Name (Top)" and "Name (Bottom)"): paired when the leftovers
  // agree in number, top to bottom.
  const looseTexts = textLayers.filter((l) => !assigned.has(l.name) && l.editable !== false);
  const looseGelatoTexts = gelatoTexts.filter((m) => !used.has(m) && !/\(fixed\)/i.test(m.name));
  if (looseTexts.length > 0 && looseTexts.length === looseGelatoTexts.length) {
    const ours = [...looseTexts].sort((a, b) => rowRank(a.name) - rowRank(b.name));
    const theirs = [...looseGelatoTexts].sort((a, b) => a.y - b.y);
    const ordered = ours.length === 1 || ours.every((l) => rowRank(l.name) !== 1);
    if (ordered) ours.forEach((layer, i) => claim(layer, [theirs[i]]));
  }

  // Photos: every slot sharing the layer's name, else whatever slots are left
  // when exactly one photo layer is unplaced.
  const slots = gelatoImages.filter((m) => !isFurniture(m.name));
  const photoLayers = imageLayers.filter((layer) => layer.editable !== false);

  for (const layer of photoLayers) {
    const hits = slots.filter((m) => !used.has(m) && sameName(m.name, layer.name));
    if (hits.length) claim(layer, hits);
  }
  const loosePhotos = photoLayers.filter((l) => !assigned.has(l.name));
  const looseSlots = slots.filter((m) => !used.has(m));
  if (loosePhotos.length === 1 && looseSlots.length > 0) claim(loosePhotos[0], looseSlots);

  // Logos: by name, else the one left over on each side.
  const logos = gelatoImages.filter((m) => isFurniture(m.name));
  const logoLayers = imageLayers.filter((layer) => layer.editable === false);

  for (const layer of logoLayers) {
    const hit = logos.find((m) => !used.has(m) && sameName(m.name, layer.name));
    if (hit) claim(layer, [hit]);
  }
  const looseLogos = () => logos.filter((m) => !used.has(m));
  const looseLogoLayers = () => logoLayers.filter((l) => !assigned.has(l.name));
  // A logo for a logo, when each side has exactly one left.
  {
    const ours = looseLogoLayers().filter((l) => /logo/i.test(l.name));
    const theirs = looseLogos().filter((m) => /logo/i.test(m.name));
    if (ours.length === 1 && theirs.length === 1) claim(ours[0], theirs);
  }
  if (looseLogoLayers().length === 1 && looseLogos().length === 1) claim(looseLogoLayers()[0], looseLogos());

  // Gelato stacks its media bottom to top; a picture below every photo slot
  // (a background) prints below the photos too.
  const photoIndexes = [...assigned.entries()]
    .filter(([name]) => photoLayers.some((l) => l.name === name))
    .flatMap(([, items]) => items.map((m) => media.indexOf(m)));
  const lowestPhoto = photoIndexes.length ? Math.min(...photoIndexes) : Infinity;
  const under = (m) => media.indexOf(m) < lowestPhoto;

  // Gelato offsets a picture inside its box (px/py/pw/ph) and trims whatever
  // falls outside it. The print gets the same trimmed picture: drawn whole, a
  // half wreath prints as a full one, and a background taller than the sheet
  // cannot be drawn at all. `crop` is the part to keep, in fractions of the
  // picture. A turned box keeps the whole picture.
  function fixedPrint(m, layerName) {
    const image = {
      x: m.x + (Number(m.px) || 0),
      y: m.y + (Number(m.py) || 0),
      width: Number(m.pw) || m.width,
      height: Number(m.ph) || m.height,
      r: m.r,
    };

    const kept = {
      x: Math.max(image.x, m.x),
      y: Math.max(image.y, m.y),
      right: Math.min(image.x + image.width, m.x + m.width),
      bottom: Math.min(image.y + image.height, m.y + m.height),
    };
    const width = kept.right - kept.x;
    const height = kept.bottom - kept.y;
    const trimmed =
      !wrapAngle(m.r) &&
      width > 0 &&
      height > 0 &&
      (image.width - width > 0.01 || image.height - height > 0.01);

    const crop = trimmed
      ? {
          x: (kept.x - image.x) / image.width,
          y: (kept.y - image.y) / image.height,
          width: width / image.width,
          height: height / image.height,
        }
      : null;

    // The printed shape, so a picture Gelato stretches to fill its box can be
    // stretched the same way instead of printing smaller than the box.
    const aspect = trimmed ? width / height : image.width / image.height;

    report.logos.push({ layerName, imageId: m.imageId, aspect, ...(crop ? { crop } : {}) });

    return {
      ...toBox(trimmed ? { x: kept.x, y: kept.y, width, height } : image),
      ...(under(m) ? { under: true } : {}),
    };
  }

  const result = layers.map((layer) => {
    const items = assigned.get(layer.name);

    if (!items) {
      report.unmatchedLayers.push(layer.name);
      return layer;
    }

    if (layer.type === "text") {
      const [m] = items;
      const e = m.extra || {};
      const fontFile = gelatoFontFile(e.fontFamily);

      if (!fontFile) {
        report.missingFonts.push(`${layer.name}: ${e.fontFamily}`);
        return layer;
      }

      const text = {
        engine: "outline",
        fontFile,
        fontSize: (Number(e.fontSize) * PT_TO_MM) / box.width,
        align: e.textAlign || "left",
        color: m.fill || "#000000",
        letterSpacing: (Number(e.letterSpacing) || 0) / 1000,
        lineHeight: Number(e.lineHeight) || 1,
        wrap: e.wrapping === "fit-one-line" || e.wrapping === "fit" ? e.wrapping : "words",
      };

      // The customer's own wording comes from the order; only set wording
      // is fixed here, exactly as the design has it.
      if (layer.editable === false && String(e.text ?? "").trim()) text.content = String(e.text);

      if (e.stroke?.color && Number(e.stroke.width) > 0) {
        text.strokeColor = e.stroke.color;
        text.strokeWidth = Number(e.stroke.width);
      }

      return { ...layer, print: { ...toBox(m), text } };
    }

    if (layer.editable === false) {
      const [m] = items;
      const print = fixedPrint(m, layer.name);
      if (layer.print?.imageKey) print.imageKey = layer.print.imageKey;

      return { ...layer, print };
    }

    // Photo slots, left to right; the first is the layer's own box.
    const ordered = [...items].sort((a, b) => a.x - b.x);
    const print = { ...toBox(ordered[0]) };
    if (ordered.length > 1) print.repeat = ordered.slice(1).map(toBox);

    return { ...layer, print };
  });

  // Pictures only Gelato's design has (a background): added for print only.
  // No storefront image, so the product page never draws them.
  for (const m of looseLogos()) {
    if (!m.imageId || layers.some((l) => sameName(l.name, m.name))) continue;
    used.add(m);
    report.added.push(m.name);
    result.push({
      ...normalizeLayer({ type: "image", name: m.name, editable: false }, result.length),
      print: fixedPrint(m, m.name),
    });
  }

  report.unmatchedGelato = media
    .filter((m) => (m.type === "text" || m.type === "image") && !used.has(m))
    .map((m) => m.name);

  report.ok =
    report.unmatchedGelato.length === 0 &&
    report.unmatchedLayers.length === 0 &&
    report.missingFonts.length === 0;

  return {
    layers: result,
    printFileRequirements: `${sheetMm.width}x${sheetMm.height}mm`,
    report,
  };
}
