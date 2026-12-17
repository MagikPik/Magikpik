# Complete Print File Per Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every order sends Gelato one composed print file (background, photo in its slot, fixed graphics,
names), never the bare photo. The file's link is shown on the Shopify order and on the app's Orders page.

**Architecture:** The compositor (`composePrintFile`) already exists. `fulfillment.server.js` currently falls
back to the raw artwork when composing fails. This plan replaces that fallback with a hold in review. It
also rebuilds a missing print file at submission time, so an order held before the design was fixed goes
out complete once approved. After a successful Gelato submission, an injected `publishPrintFile` dependency
writes a note line and a pinned order metafield to Shopify.

**Tech Stack:** Node ESM, React Router (Shopify app template), Prisma/Postgres, sharp, Shopify Admin
GraphQL, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-17-complete-print-file-design.md`

## Global Constraints

- Photo placement matches the approved preview (slot fill, "cover"). `_mt_placement` zoom/offset is NOT applied.
- When compositing is enabled (`PRINT_FILE_COMPOSITE=true`), the raw artwork is never sent to Gelato. A failed build holds the item at `PENDING_REVIEW` with the reason in `lastError`.
- When `PRINT_FILE_COMPOSITE` is not `true`, behaviour is unchanged, and all existing tests stay green.
- Publishing to Shopify never fails or undoes a Gelato submission. Errors are logged only.
- Metafield: namespace `magikpik`, key `print_files`, type `list.url`, definition name `Print file`, pinned, owner type `ORDER`.
- The note line appended to the order note is exactly: `Print file sent to Gelato (order <gelatoOrderId>): <url>`, one line per item. The existing note is preserved, and a line whose gelatoOrderId is already present is not added again.
- Links use the existing `FULFILMENT_TTL_MS` (30 days). The app's Orders page re-signs on every load.
- Scope `write_orders` is added to `shopify.app.toml`. That file already carries uncommitted live-app changes, so do NOT commit it. The user deploys it.
- No Claude/Anthropic attribution lines in commit messages.

## Review Focus

1. Order review switched OFF and the print file fails: the item must be held in review, not submitted. Covered in Task 1, `holds instead of submitting raw artwork when review is off`.
2. An order held before the print area was set, then approved after it is set: it must rebuild and send the composed file. Covered in Task 1, `approve rebuilds a missing print file and sends it`.
3. Missing `write_orders` scope or a GraphQL error during publish: the Gelato submission stays `SUBMITTED`. Covered in Task 2, `publish failure does not undo submission`.
4. A retry or re-approve of the same order must not duplicate note lines. Covered in Task 2, `note line is not duplicated`.
5. Two customized line items in one order: the metafield lists both URLs. Covered in Task 2, `publishes every item's print file`.

---

### Task 1: Hold instead of sending raw artwork; rebuild at submission

**Files:**
- Modify: `app/lib/fulfillment.server.js`
- Test: `tests/print-file-guard.test.js` (new; use `createFakePrisma` from `tests/helpers/fake-prisma.js`, extending the helper with `productMapping`/`include` support if it lacks it)

**Interfaces:**
- Consumes: `composePrintFile` via `deps.composePrintFile` (already injectable), `printFileCompositingEnabled(env)`.
- Produces: `export async function ensurePrintFile({ shop, record, baseUrl, deps }) -> { ok: true, target } | { ok: false, error: string }`. When `target.printFileKey` is set it returns the target unchanged. Otherwise it loads the customization (with `productMapping`) by `record.customizationId`, runs `attachPrintFile` on a copy of the target, and returns ok only if `printFileKey` is now set.
- `submitClaimedItems({ shop, order, records, deps, baseUrl })` gains an optional `baseUrl`. `approveOrderItems` and `retryOrderItems` accept `baseUrl` in their first argument and pass it through.

- [ ] **Step 1: Write the failing tests** (env `PRINT_FILE_COMPOSITE=true` set inside each test, restored after)
  - `holds instead of submitting raw artwork when review is off`: settings `{ orderReviewEnabled: false }`; `composePrintFile` stub returns `{ ok:false, error:"This design has no print area configured." }`. Assert `createGelatoOrder` is never called, the row status is `PENDING_REVIEW`, and `lastError` contains `no print area`.
  - `sends the composed file, not the artwork`: the stub returns `{ ok:true, key:"printfiles/s/a.png" }`. Assert the Gelato payload `items[0].files[0].url` contains `printfiles/s/a.png` and does not contain `/artwork/`.
  - `approve rebuilds a missing print file and sends it`: the row is held with no `printFileKey`. The stub fails on the first call and succeeds on the second. Call `approveOrderItems({ shop, shopifyOrderId, baseUrl:"https://app.test" }, deps)`. Assert status `SUBMITTED` and the URL contains the print-file key.
  - `approve keeps the item in review when rebuild still fails`: assert status `PENDING_REVIEW`, the reason in `lastError`, and no Gelato call.
  - `compositing disabled keeps legacy behaviour`: env unset. The raw artwork URL is sent.

- [ ] **Step 2: Run to verify they fail**
  Run: `node --test tests/print-file-guard.test.js`. Expected: FAIL. (`ensurePrintFile` is not exported, and the item is submitted with the raw artwork.)

- [ ] **Step 3: Implement**
  - In `processOrderCreated`: after `claimOrderItems`, when compositing is enabled, move any claimed row whose `requestPayload.target.printFileError` is set to `PENDING_REVIEW` with `lastError` = that error. Exclude those rows from immediate submission.
  - In `submitClaimedItems`: when compositing is enabled, call `ensurePrintFile` per record before `buildGelatoOrderItem`. On failure, update the row to `PENDING_REVIEW` with `lastError` and skip it; the row does not count as `failed`. On success, use the returned target, and persist it back into `requestPayload.target` with the update that records submission.

- [ ] **Step 4: Run tests**
  Run: `npm test`. Expected: all pass, including the existing `fulfillment.test.js` and `order-review.test.js`.

- [ ] **Step 5: Commit**
  `git add app/lib/fulfillment.server.js tests/print-file-guard.test.js tests/helpers/fake-prisma.js && git commit -m "Hold an order instead of printing the bare photo"`

### Task 2: Publish the print file to the Shopify order

**Files:**
- Create: `app/lib/order-print-file.server.js`
- Modify: `app/lib/fulfillment.server.js` (call the dependency after a successful submit)
- Modify: `app/routes/webhooks.orders.create.jsx`, `app/routes/app.orders.jsx` (approve, retry and sync-recent paths pass `publishPrintFile` and `baseUrl`)
- Modify: `shopify.app.toml` (append `write_orders` to `scopes`; do not commit)
- Test: `tests/order-print-file.test.js`

**Interfaces:**
- Produces: `export async function publishPrintFile(admin, { shopifyOrderId, items: [{ printFileUrl, gelatoOrderId }] }) -> { ok: boolean, error?: string }`. It never throws.
- Produces: `export function appendNoteLines(existingNote: string, items) -> string`. Pure, and holds the dedupe rule.
- Consumes in fulfillment: `deps.publishPrintFile?.({ shopifyOrderId, items })` is called after the `SUBMITTED` update with the items that have `target.printFileKey`. `printFileUrl = target.artworkUrl`, which is the signed print-file URL after Task 1. The call is wrapped in try/catch.
- In routes: `publishPrintFile: (args) => publishPrintFile(admin, args)`.

- [ ] **Step 1: Write the failing tests** (fake `admin.graphql(query, {variables})` records calls and returns canned JSON)
  - `appendNoteLines keeps the customer note and adds one line per item`: `"Gift wrap please"` plus one item gives `"Gift wrap please\n\nPrint file sent to Gelato (order g1): https://x/p.png"`.
  - `note line is not duplicated`: running it twice with the same `gelatoOrderId` gives the same string.
  - `publishes every item's print file`: two items. `metafieldsSet` receives namespace `magikpik`, key `print_files`, type `list.url`, and a JSON array value of both URLs.
  - `creates the pinned definition once`: `metafieldDefinitionCreate` returning `userErrors:[{code:"TAKEN"}]` is treated as success.
  - `publish failure does not undo submission` (in fulfillment): `publishPrintFile` throws, and the row is still `SUBMITTED`.

- [ ] **Step 2: Run to verify they fail**
  Run: `node --test tests/order-print-file.test.js`. Expected: FAIL (the module is missing).

- [ ] **Step 3: Implement** `order-print-file.server.js` with GraphQL calls:
  `metafieldDefinitionCreate(definition:{name:"Print file", namespace:"magikpik", key:"print_files", type:"list.url", ownerType:ORDER, pin:true})`, then `order(id){ note }`, then `orderUpdate(input:{id, note})`, then `metafieldsSet`. The order GID is `gid://shopify/Order/<id>`. Wire the dependency into the four call sites and add `write_orders` to the toml scopes.

- [ ] **Step 4: Run tests**
  Run: `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** (excluding `shopify.app.toml`)
  `git add app/lib/order-print-file.server.js app/lib/fulfillment.server.js app/routes/webhooks.orders.create.jsx app/routes/app.orders.jsx tests/order-print-file.test.js && git commit -m "Show the print file sent to Gelato on the Shopify order"`

### Task 3: Print file and hold reason on the app's Orders page

**Files:**
- Modify: `app/lib/fulfillment.server.js` (`listGelatoOrderItems` adds `printFileUrl`)
- Modify: `app/routes/app.orders.jsx` (row shows a "Print file" link and the hold reason)
- Test: `tests/fulfillment.test.js` (add a test for the exported helper)

**Interfaces:**
- Produces: `export function printFileUrlFor(record, baseUrl) -> string`, equal to `freshAssetUrl(record.requestPayload?.target?.printFileKey, "", baseUrl)`. It returns `""` when there is no key.

- [ ] **Step 1: Failing test** `printFileUrlFor signs the stored print-file key`. With `SHOPIFY_APP_URL`/signing secret set as the other tests do, the result contains `/uploads/printfiles/` and `sig=`. A record without a key gives `""`.
- [ ] **Step 2: Run** `node --test tests/fulfillment.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** The helper feeds `printFileUrl` into each listed row. In the order row, render `<a href={printFileUrl} target="_blank">Print file</a>` when set. For `PENDING_REVIEW` rows with `lastError`, show the error text under the status.
- [ ] **Step 4: Run** `npm test` and `npm run lint`. Expected: pass.
- [ ] **Step 5: Commit** `git commit -m "Show the print file and hold reason on the Orders page" -- app/lib/fulfillment.server.js app/routes/app.orders.jsx tests/fulfillment.test.js`

### Rollout (manual, done by the user, not code)

1. On the Render service `magikpik`, set `PRINT_FILE_COMPOSITE=true`, `PRINT_FILE_SLOTS=true` and `PRINT_FILE_COMPOSITE_TEXT=true`. Keep `GENERATION_COMPOSITE_TEXT` off, or the names print twice.
2. In the app admin, for each mug design, enter `204x100mm` in "print file requirements" and set each photo slot's print position.
3. Run `shopify app deploy` with the updated scopes. The client approves the `write_orders` prompt in Shopify admin.
4. Verify: rebuild the print files for #1003/#1004 and send them as Gelato **drafts** with the scratchpad draft script. Check Gelato "print details" shows the background, the photo in its slot and both names. Then delete the drafts. Get the client's agreement before deploying, since they asked for no code changes earlier.
