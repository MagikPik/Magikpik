# Complete print file per order — design

Date: 2026-12-17. Status: approved.

## Intent
Orders #1003 and #1004 would have printed the bare AI portrait, stretched across the mug, with no names
and no background. Gelato prints exactly one file per item and reads nothing else from the Shopify order.
So the app must build that one file complete, send it, and show which file it sent.

## Goals
- When an order arrives, build one print file at the design's print size (mug: 204x100 mm, 300 DPI). It holds
  the background, the customer's photo in its slot(s), fixed graphics and both names.
- That file, and only that file, is what Gelato receives.
- The file is visible on the Shopify order: an order note plus a pinned order metafield "Print file" with
  the link. It also appears on the app's Orders page next to the preview.
- If the file cannot be built, the order is held in review with the reason shown. A bare photo is never
  sent as a fallback.

## Non-goals
- Applying the customer's `_mt_placement` zoom and offset. The approved Gelato preview ignores them, and the
  print matches the preview the customer approved (the photo fills its slot, "cover").
- Gelato's own Shopify-app orders (channel "shopify"). They are created outside this app; the client
  cancels them.
- Writing to Shopify's order timeline itself. No API exists for that.

## Anti-goals
- Printing something different from the approved preview: a different crop, missing text, a wrong typeface.
- Silently sending an incomplete file.

## Constraints
- Shopify has no API to add order timeline comments. A note and a metafield are the closest equivalents.
  Both need the `write_orders` scope, so the client must approve one scope update.
- The client said "no code changes" for the earlier check. This change needs their agreement before
  deploy.
- The print area and slot print positions are per-design admin data. Code cannot infer them
  (see `print-geometry.js`).

## Approaches
1. **Build on the existing compositor (chosen).** `composePrintFile` already stacks the background, slots,
   fixed layers and text. The work is to make it the default, make failure hold the order instead of falling
   back, and publish the result to Shopify and the admin page.
2. Let Gelato compose it through the template or Personalization Studio. Ruled out: Gelato confirmed there
   is no API for it.
3. Compose in the browser at checkout. Ruled out: the browser does not know the print geometry, and a file
   from the client side cannot be trusted.

## Decided
- Photo placement matches the approved preview, not `_mt_placement`.
- Visibility: an order note plus a pinned order metafield with the print-file link, and the link on the app's
  Orders page.
- On failure: hold in review with the reason. Never send the raw artwork.
- Prerequisite: the merchant enters `204x100mm` and the slot print positions on each mug design.

## Left to the builder
- Whether the switches (`PRINT_FILE_COMPOSITE`, `_SLOTS`, `_TEXT`) become defaults or stay as env, provided
  production ends up with all of them on.
- The metafield namespace and key, and the note wording.
- The link's lifetime. Long enough for review and Gelato's download; it is re-signed at submission.
