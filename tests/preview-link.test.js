import test from "node:test";
import assert from "node:assert/strict";

process.env.ARTWORK_SIGNING_SECRET =
  process.env.ARTWORK_SIGNING_SECRET || "test-signing-secret";

const { buildPreviewLinkUrl, PREVIEW_LINK_TTL_MS } = await import(
  "../app/lib/customizations.server.js"
);

const DAY = 24 * 60 * 60 * 1000;

test("the design picture link lasts two years", () => {
  assert.equal(PREVIEW_LINK_TTL_MS, 730 * DAY);

  const now = Date.UTC(2026, 11, 21);
  const url = buildPreviewLinkUrl("mockups/s/a.jpg", "https://magikpik.onrender.com", now);
  const exp = Number(new URL(url).searchParams.get("exp"));

  // Customers reopen old orders from the email and the order page.
  assert.equal(exp, now + 730 * DAY);
  assert.match(url, /^https:\/\/magikpik\.onrender\.com\/uploads\/mockups\/s\/a\.jpg\?exp=\d+&sig=/);
});
