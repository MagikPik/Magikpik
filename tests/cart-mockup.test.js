/**
 * The cart swap, driven against a fake DOM.
 *
 * This script only ever runs in a shopper's browser, on a theme we do not
 * control, at the one moment money is involved — so the behaviour that matters
 * is not "does it swap the picture" but "what does it do when it cannot".
 *
 * Two failures have already reached a real cart:
 *
 *   1. It painted a url signed on a hostname that no longer existed. The swap
 *      "succeeded", the image 404'd, and the shopper saw a broken picture of
 *      the thing they were buying.
 *   2. Preferring the rendered link over the proxy path meant that dead url
 *      was chosen even though a working one was available on the same line.
 *
 * Both are pinned here.
 */

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";

const SOURCE = fs.readFileSync(
  "extensions/magiktoon-personalization/assets/cart-mockup.js",
  "utf8",
);

/**
 * Enough DOM to run the script: rows carrying an image, an optional design
 * link, and an Image constructor whose success is decided per url.
 */
function browser({ cart = { items: [] }, reachable = () => true, links = [] } = {}) {
  const warnings = [];

  function makeImage(width, height) {
    return {
      tagName: "IMG",
      src: "product.jpg",
      clientWidth: width,
      clientHeight: height,
      naturalWidth: width,
      naturalHeight: height,
      attributes: {},
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
    };
  }

  // One cart row: a small icon and the product photo, so "largest image wins"
  // is actually exercised rather than assumed.
  const rows = (cart.items || []).map((item, index) => {
    const icon = makeImage(16, 16);
    const photo = makeImage(300, 300);
    const anchor = links[index]
      ? { href: links[index], getAttribute: () => links[index] }
      : null;

    const row = {
      item,
      images: [icon, photo],
      photo,
      anchor,
      querySelector: (sel) => (sel === "img" ? icon : null),
      querySelectorAll(sel) {
        if (sel === "img") return this.images;
        return anchor && sel.includes("uploads") ? [anchor] : [];
      },
    };

    if (anchor) anchor.parentElement = row;

    return row;
  });

  const document = {
    readyState: "complete",
    body: {},
    addEventListener() {},
    querySelector(sel) {
      const match = /data-cart-item-key="([^"]+)"/.exec(sel);
      if (!match) return null;
      return rows.find((row) => row.item.key === match[1]) || null;
    },
    querySelectorAll(sel) {
      if (sel.includes("uploads")) {
        return rows.map((row) => row.anchor).filter(Boolean);
      }
      return [];
    },
    createElement: () => ({}),
  };

  const context = {
    document,
    window: { MagikToonCart: { proxyBase: "/apps/magiktoon" }, setTimeout, clearTimeout },
    console: { warn: (message) => warnings.push(String(message)) },
    setTimeout,
    clearTimeout,
    Promise,
    Image: class {
      set src(url) {
        // Resolve on the microtask queue, as a real load would.
        Promise.resolve().then(() =>
          reachable(url) ? this.onload?.() : this.onerror?.(),
        );
      }
    },
    fetch: async () => ({ ok: true, json: async () => cart }),
  };

  context.window.MutationObserver = undefined;
  vm.createContext(context);
  vm.runInContext(SOURCE, context);

  return { rows, warnings };
}

/** Let the promise chain inside the script settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const ITEM = {
  key: "line-1",
  title: "Mug",
  variant_id: 1,
  properties: { _mt_customization_id: "cust_1" },
};

test("the design replaces the product photo when it loads", async () => {
  const { rows } = browser({ cart: { items: [ITEM] } });

  await settle();

  assert.equal(rows[0].photo.src, "/apps/magiktoon/preview-image/cust_1");
});

test("the largest image in the row is the one swapped, not the first", async () => {
  const { rows } = browser({ cart: { items: [ITEM] } });

  await settle();

  // The 16x16 icon comes first in the DOM and must be left alone.
  assert.equal(rows[0].images[0].src, "product.jpg");
});

test("a design that cannot be loaded leaves the product photo alone", async () => {
  // The failure that reached a real cart: the swap succeeded, the image 404'd,
  // and the shopper saw a broken picture instead of the mug.
  const { rows, warnings } = browser({
    cart: { items: [ITEM] },
    reachable: () => false,
  });

  await settle();

  assert.equal(rows[0].photo.src, "product.jpg", "the theme's photo must survive");
  assert.equal(rows[0].photo.getAttribute("data-mtc-design"), null);
  assert.match(warnings.join(" "), /could not be loaded/);
});

test("srcset is cleared, or the theme's photo returns at the next resize", async () => {
  const { rows } = browser({ cart: { items: [ITEM] } });

  rows[0].photo.setAttribute("srcset", "product-2x.jpg 2x");

  await settle();

  assert.equal(rows[0].photo.getAttribute("srcset"), null);
});

test("the proxy path is preferred over a rendered link that has expired", async () => {
  // Both are on the line. The link is a signed url from a hostname that no
  // longer resolves; the proxy path still does. Choosing the link was the bug.
  const dead = "https://old-tunnel.example/uploads/mockups/a.png?sig=x";

  const { rows } = browser({
    cart: { items: [ITEM] },
    links: [dead],
    reachable: (url) => !url.startsWith("https://old-tunnel"),
  });

  await settle();

  assert.equal(rows[0].photo.src, "/apps/magiktoon/preview-image/cust_1");
});

test("a line with no design of its own is never touched", async () => {
  const plain = { key: "line-2", title: "Plain mug", variant_id: 2, properties: {} };

  const { rows } = browser({ cart: { items: [plain] } });

  await settle();

  assert.equal(rows[0].photo.src, "product.jpg");
});

/**
 * What a matched row gains besides its picture: the picture opens the design
 * over the cart, and the long "Custom design" line goes.
 *
 * A fuller row than the one above, since this is about the markup around the
 * picture: a product link wrapping the photo, and the property line holding
 * the design link.
 */
function cartRow({ propertyText }) {
  const url = "https://app.example/uploads/mockups/shop/abc.jpg?exp=1&sig=xyz";
  const appended = [];

  const node = (extra = {}) => ({
    style: {},
    attributes: {},
    listeners: {},
    children: [],
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    hasAttribute(name) { return name in this.attributes; },
    removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    appendChild(child) { this.children.push(child); },
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => true,
    focus() {},
    remove() {},
    ...extra,
  });

  const productLink = node({ tagName: "A" });
  const photo = node({
    tagName: "IMG",
    src: "product.jpg",
    clientWidth: 300,
    clientHeight: 300,
    closest: (sel) => (sel === "a" ? productLink : null),
  });

  const line = node({ tagName: "P", textContent: propertyText(url) });
  const designLink = node({
    tagName: "A",
    href: url,
    textContent: url,
    parentElement: line,
    closest: () => null,
  });
  designLink.getAttribute = (name) => (name === "href" ? url : null);

  const row = node({
    tagName: "TR",
    querySelector(sel) {
      if (sel === "img[data-mtc-design]") return photo.attributes["data-mtc-design"] ? photo : null;
      return sel === "img" ? photo : null;
    },
    querySelectorAll(sel) {
      if (sel === "img") return [photo];
      return sel.includes("uploads") ? [designLink] : [];
    },
  });
  line.parentElement = row;

  const document = {
    readyState: "complete",
    body: node({ appendChild: (child) => appended.push(child) }),
    addEventListener() {},
    removeEventListener() {},
    contains: () => true,
    querySelector: (sel) => (sel.includes("line-1") ? row : null),
    querySelectorAll: (sel) => (sel.includes("uploads") ? [designLink] : []),
    createElement: () => node(),
  };

  const context = {
    document,
    window: { MagikToonCart: { proxyBase: "/apps/magiktoon" }, setTimeout, clearTimeout },
    console: { warn() {} },
    setTimeout,
    clearTimeout,
    Promise,
    Image: class {
      set src(value) { Promise.resolve().then(() => this.onload?.()); }
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        items: [{ ...ITEM, properties: { ...ITEM.properties, "Custom design": url } }],
      }),
    }),
  };

  context.window.MutationObserver = undefined;
  context.window.location = { pathname: "/cart" };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);

  return { photo, productLink, designLink, line, appended };
}

test("clicking the cart picture opens the design over the cart, not the product page", async () => {
  const { photo, productLink, appended } = cartRow({
    propertyText: (url) => `Custom design: ${url}`,
  });

  await settle();

  assert.equal(photo.src, "/apps/magiktoon/preview-image/cust_1");

  let prevented = false;
  productLink.listeners.click({
    preventDefault: () => { prevented = true; },
    stopPropagation() {},
  });

  assert.equal(prevented, true, "the link to the blank product must not be followed");
  assert.equal(appended.length, 1, "the design is shown over the page");
  assert.equal(appended[0].attributes.role, "dialog");
  assert.equal(appended[0].children[0].src, "/apps/magiktoon/preview-image/cust_1");
});

test("the long Custom design line is hidden", async () => {
  const { line, designLink } = cartRow({ propertyText: (url) => `Custom design: ${url}` });

  await settle();

  assert.equal(line.style.display, "none");
  // Still in the page: the link is how a row is told from its neighbours.
  assert.equal(designLink.textContent.includes("/uploads/"), true);
});

test("a line that also holds the customer's own text is shortened, never hidden", async () => {
  // Every property in one paragraph. Hiding it would take the name off the cart.
  const { line, designLink } = cartRow({
    propertyText: (url) => `Custom design: ${url} Name: KEITE Year: 1976`,
  });

  await settle();

  assert.notEqual(line.style.display, "none");
  assert.equal(designLink.textContent, "View your design");
});

test("a lazy-loaded cart photo is disarmed, so the theme cannot put its own back", async () => {
  // The live theme prints the photo as a placeholder with the real address in
  // data-srcset, and its loader copies that into srcset on scroll. That landed
  // after the swap: the cart showed the product photo, a click showed the design.
  const { photo } = cartRow({ propertyText: (url) => `Custom design: ${url}` });

  photo.attributes["data-srcset"] = "product_150x.jpg 1x, product_150x@2x.jpg 2x";
  photo.attributes["data-master"] = "product_{width}x.jpg";
  photo.attributes.onload = "theme.LazyImage.inlineCheck(this)";

  const classes = new Set(["rimage__img", "lazyload"]);
  photo.classList = {
    remove: (...names) => names.forEach((name) => classes.delete(name)),
    add: (name) => classes.add(name),
  };

  await settle();

  assert.equal(photo.src, "/apps/magiktoon/preview-image/cust_1");
  assert.equal(photo.getAttribute("data-srcset"), null, "nothing left for the loader to load");
  assert.equal(photo.getAttribute("data-master"), null);
  assert.equal(photo.getAttribute("onload"), null);
  assert.equal(classes.has("lazyload"), false, "the loader no longer looks at it");
  assert.equal(classes.has("lazyloaded"), true, "and the theme still shows it");
});
