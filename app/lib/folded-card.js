/**
 * Folded cards print on both sides of the sheet.
 *
 * Gelato: for a folded card the "default" file is the outside (cover and
 * back), and the inner pages take a file of type "inside"; a product with more
 * than one print area needs a file for each. Gelato names its folded cards
 * "..._folded_cards_..." with a crease ("_ft_crease-...").
 */
export function printsInside(productUid) {
  const uid = String(productUid || "");

  return /folded_cards/.test(uid) && /_ft_crease/.test(uid);
}
