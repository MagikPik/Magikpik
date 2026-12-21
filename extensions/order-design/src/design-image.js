// Which picture shows the customer's own design for one order line.
//
// The app saves a link to the mug mockup on each personalised line twice: a
// hidden `_mt_preview_url` and a visible "Custom design" detail. Shopify does
// not say whether hidden details reach extensions, so both are tried.

const KEYS = ["_mt_preview_url", "Custom design"];

/** @returns {string} an https URL, or "" when the line has no design. */
export function designImageUrl(attributes) {
  const list = Array.isArray(attributes) ? attributes : [];

  for (const key of KEYS) {
    const value = String(list.find((attribute) => attribute?.key === key)?.value ?? "").trim();

    if (/^https:\/\//i.test(value)) return value;
  }

  return "";
}
