import test from "node:test";
import assert from "node:assert/strict";

const { designImageUrl } = await import(
  "../extensions/order-design/src/design-image.js"
);

const URL = "https://magikpik.onrender.com/uploads/mockups/s/a.jpg?exp=1&sig=x";

test("uses the hidden design link saved on the order line", () => {
  assert.equal(designImageUrl([{ key: "_mt_preview_url", value: URL }]), URL);
});

test("falls back to the visible Custom design detail", () => {
  // Shopify may hide underscore details from extensions; this one is always shown.
  assert.equal(designImageUrl([{ key: "Custom design", value: URL }]), URL);
});

test("prefers the hidden link when both are present", () => {
  assert.equal(
    designImageUrl([
      { key: "Custom design", value: "https://other.example/b.jpg" },
      { key: "_mt_preview_url", value: URL },
    ]),
    URL,
  );
});

test("shows nothing for a normal product or an unsafe link", () => {
  assert.equal(designImageUrl([]), "");
  assert.equal(designImageUrl(undefined), "");
  assert.equal(designImageUrl([{ key: "Name", value: "Fiona" }]), "");
  assert.equal(designImageUrl([{ key: "_mt_preview_url", value: "http://plain.example/a.jpg" }]), "");
  assert.equal(designImageUrl([{ key: "_mt_preview_url", value: "javascript:alert(1)" }]), "");
});
