/**
 * MagikToon — the customer's own design as the cart line image.
 *
 * The cart shows the shop's product photo, which for a made-to-order item is a
 * plain mug. The shopper has just spent minutes on a design and then sees none
 * of it.
 *
 * HOW THE DESIGN IS FOUND
 * -----------------------
 * The line already carries it. The visible "Custom design" property renders as
 * a link to the approved image, and that link sits INSIDE the row it belongs
 * to. So the row is found by walking up from the link until an ancestor also
 * holds a product image — no theme-specific selectors, no cart fetch, and no
 * chance of pairing a design with the wrong line.
 *
 * That is a better signal than anything guessed from markup, and it is the one
 * the merchant can see on the page.
 *
 * A cart fetch remains as a fallback for themes that print properties as plain
 * text rather than links; there the hidden customization id is read from
 * /cart.js and the design served through a stable app-proxy path.
 *
 * WHAT ELSE CHANGES ON A MATCHED ROW
 * ---------------------------------
 * Two things, both about the design the row now shows:
 *
 *   - The picture opens the design, large, over the cart. It used to follow
 *     the theme's link to the product page, which shows the blank product —
 *     the opposite of what someone clicking their own design wants.
 *   - The "Custom design" line is hidden. It printed the design's signed
 *     address in full, three lines of letters and digits, and following it
 *     left the shop for a bare image with no way back.
 *
 * Nothing else is touched: no layout, no classes, no other text. A row that
 * cannot be matched is left alone: a cart showing the stock photo is where we
 * started, a cart broken by an app is lost revenue.
 */
(function () {
  "use strict";

  var ID_PROPERTY = "_mt_customization_id";

  /** The visible property the theme renders as the design link. */
  var VISIBLE_PROPERTY = "Custom design";

  /** Our signed asset path. Every design link on the page carries it. */
  var ASSET_PATH = "/uploads/";

  /** The design thumbnail this script adds to a row that shows no image. */
  var INSERTED_CLASS = "mtc-cart-design";

  /** Containers themes commonly use for one cart line. */
  var ROW_SELECTOR =
    "tr, li, .cart-item, .cart__row, [class*='cart-item'], [class*='cart__item'], " +
    "[class*='CartItem'], [class*='line-item'], [class*='line_item']";

  var config = window.MagikToonCart || {};
  var proxyBase = String(config.proxyBase || "/apps/magiktoon").replace(/\/+$/, "");

  // Two different failures, reported once each. Sharing one flag meant
  // whichever happened first silenced the other, and they need opposite fixes:
  // one is the theme's markup, the other is the app being unreachable.
  var warnedUnreachable = false;
  var warnedUnmatched = false;

  function toArray(list) {
    return Array.prototype.slice.call(list || []);
  }

  /**
   * The product photo in a row, which is not reliably the first image in it.
   *
   * Rows open with spacers, badges and remove icons. Swapping the first image
   * found leaves the product untouched while reporting success, which is the
   * hardest kind of failure to notice.
   */
  function productImage(row) {
    var images = toArray(row.querySelectorAll("img")).filter(function (image) {
      return String(image.getAttribute("class") || "").indexOf(INSERTED_CLASS) === -1;
    });

    if (images.length === 0) return null;

    var best = images[0];
    var bestArea = 0;

    images.forEach(function (image) {
      var width = image.clientWidth || image.naturalWidth || 0;
      var height = image.clientHeight || image.naturalHeight || 0;
      var area = width * height;

      if (area > bestArea) {
        bestArea = area;
        best = image;
      }
    });

    return best;
  }

  /**
   * The row a design link belongs to.
   *
   * The nearest ancestor that also holds an image. Climbing stops as soon as an
   * ancestor holds a SECOND design link, because that means we have left the
   * row and reached the cart — and swapping there would put one customer's
   * design onto every line.
   */
  function rowFor(anchor) {
    // A recognisable line container first. Some themes print no image in the
    // row at all, and climbing in search of one then runs out of steps — or
    // into the whole cart — and the line was silently skipped.
    var line = anchor.closest ? anchor.closest(ROW_SELECTOR) : null;

    if (line && line.querySelectorAll('a[href*="' + ASSET_PATH + '"]').length === 1) {
      return line;
    }

    var node = anchor.parentElement;

    for (var steps = 0; node && steps < 10; steps += 1) {
      if (node.querySelectorAll('a[href*="' + ASSET_PATH + '"]').length > 1) return null;

      if (node.querySelector("img")) return node;

      node = node.parentElement;
    }

    return null;
  }

  /**
   * Put the design onto this row's product photo, but only once it has loaded.
   *
   * The design is fetched into a detached Image first and the row is left
   * completely alone until that succeeds. Assigning src directly is a one-way
   * door: the theme's own photo is gone the instant it is overwritten, and if
   * the design then fails to arrive the shopper is looking at a broken image in
   * their cart rather than the mug they are buying.
   *
   * It fails more often than it sounds. The url points at this app, so it
   * breaks whenever the app is unreachable, whenever a signed link has expired,
   * and — the case that started all this — whenever the address was signed on a
   * hostname that no longer exists.
   *
   * Losing the swap costs a nicer picture. Losing the picture costs the sale.
   *
   * @returns {Promise<boolean>} whether the row now carries the design.
   */
  function paint(row, url) {
    return paintImage(row, url).then(function (painted) {
      // Every time, not only on the first paint: a theme that redraws its cart
      // hands back a fresh row with the link showing and the picture unbound.
      if (painted) decorate(row, url);

      return painted;
    });
  }

  function paintImage(row, url) {
    // The app's own blocks are never a cart row. The personalisation form
    // carries data-variant-id, which the key lookup falls back to, so on a
    // product page whose variant was in the cart it was taken for a row and
    // the design was drawn into it.
    if (insideOwnBlock(row)) return Promise.resolve(false);

    var image = productImage(row);
    var inserted = row.querySelector("img." + INSERTED_CLASS);

    // Already ours, and still showing it: a theme's lazy loader can put its
    // own photo back onto an image that carries our mark.
    if (
      image &&
      isShown(image) &&
      image.getAttribute("data-mtc-design") === url &&
      showsDesign(image, url)
    ) {
      return Promise.resolve(true);
    }

    if (inserted && inserted.getAttribute("data-mtc-design") === url && !(image && isShown(image))) {
      return Promise.resolve(true);
    }

    return new Promise(function (resolve) {
      var probe = new Image();

      probe.onload = function () {
        // Re-read: the theme may have finished drawing the row meanwhile.
        image = productImage(row);

        if (image && isShown(image)) {
          setDesign(image, url);
          keepDesign(image, url);

          // The theme's photo is visible after all: one picture, not two.
          var stale = row.querySelector("img." + INSERTED_CLASS);
          if (stale) stale.remove();
        } else if (onProductPage()) {
          // Nothing is ever added to a product page: the cart's design
          // thumbnail belongs in the cart.
          resolve(false);
          return;
        } else {
          insertThumbnail(row, url);
        }

        resolve(true);
      };

      probe.onerror = function () {
        if (!warnedUnreachable) {
          warnedUnreachable = true;
          console.warn(
            "[MagikToon] The custom design could not be loaded from " +
              url +
              " — the cart is showing the product photo instead. The app may be " +
              "unreachable, or the link may have expired.",
          );
        }

        resolve(false);
      };

      probe.src = url;
    });
  }

  /** Whether the image is showing the design, and nothing is set to override it. */
  function showsDesign(image, url) {
    var current = image.getAttribute("src") || image.src;

    return current === url && !image.getAttribute("srcset");
  }

  /**
   * Put the design on the image so that it stays there.
   *
   * srcset wins over src in every browser, so it has to go or the theme's own
   * image comes straight back at the next resize.
   *
   * A lazy-loaded image has to be disarmed as well. The live theme prints its
   * cart photo as a blank placeholder with the real address in data-srcset,
   * and its loader copies that into srcset when the image scrolls into view.
   * That happened after the design went on, so the cart showed the plain
   * product photo while a click on it opened the customer's own mockup. With
   * the data- attributes and the "lazyload" class gone, the loader has nothing
   * to load and no reason to look.
   */
  function setDesign(image, url) {
    ["srcset", "sizes", "data-srcset", "data-src", "data-sizes", "data-master", "data-bgset", "onload"].forEach(
      function (name) {
        image.removeAttribute(name);
      },
    );

    image.onload = null;

    if (image.classList) {
      image.classList.remove("lazyload", "lazyloading");
      // Themes fade a lazy image in on this class; without it ours stays hidden.
      image.classList.add("lazyloaded");
    }

    image.src = url;
    image.setAttribute("data-mtc-design", url);
  }

  /**
   * Put the design back if something else replaces it.
   *
   * A loader that had already picked the image up before it was disarmed
   * still finishes its work a moment later. Watching the two attributes it
   * writes catches that, whichever loader the theme uses.
   */
  function keepDesign(image, url) {
    image.__mtcKeep = url;

    if (image.__mtcKept || !window.MutationObserver) return;
    image.__mtcKept = true;

    new MutationObserver(function () {
      if (!showsDesign(image, image.__mtcKeep)) setDesign(image, image.__mtcKeep);
    }).observe(image, { attributes: true, attributeFilter: ["src", "srcset"] });
  }

  /**
   * Make the row's picture open the design, and take the long link away.
   */
  function decorate(row, url) {
    var image = row.querySelector("img[data-mtc-design]");

    if (!image) return;

    // The theme wraps the picture in a link to the product page. Binding the
    // link as well as the picture covers a keyboard user, whose Enter lands on
    // the link and never on the image inside it.
    var link = image.closest ? image.closest("a") : null;

    if (link && row.contains(link)) {
      opensDesign(link, url);
    } else if (!image.hasAttribute("tabindex")) {
      image.setAttribute("tabindex", "0");
      image.setAttribute("role", "button");
      image.addEventListener("keydown", function (event) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          showDesign(image.__mtcDesign, image);
        }
      });
    }

    opensDesign(image, url);

    toArray(row.querySelectorAll('a[href*="' + ASSET_PATH + '"]')).forEach(function (anchor) {
      if (anchor.querySelector("img")) return;

      // Still a way in, should the line have to stay on screen.
      opensDesign(anchor, url);

      if (anchor.__mtcTidied) return;
      anchor.__mtcTidied = true;

      var parts = propertyLine(anchor, row);

      if (parts) {
        // Hidden, never removed: the link is also how a row is told apart
        // from its neighbours, on this run and every later one.
        parts.forEach(function (node) {
          node.style.display = "none";
        });
      } else {
        // The line could not be isolated from the text around it, so it
        // stays, saying what it is instead of spelling out its address.
        anchor.textContent = "View your design";
      }
    });
  }

  /** A click on this opens the design over the cart instead of leaving it. */
  function opensDesign(node, url) {
    node.__mtcDesign = url;

    if (node.__mtcOpens) return;
    node.__mtcOpens = true;

    node.style.cursor = "zoom-in";
    node.setAttribute("title", "View your design");

    node.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      showDesign(node.__mtcDesign, node);
    });
  }

  /**
   * The elements that make up the "Custom design" line, or null.
   *
   * Themes print a property as a definition pair, or as one element holding
   * the label and the link. Either is hidden whole. Anything that also holds
   * other text (every property in one paragraph, say) is refused: hiding it
   * would take the customer's name and year off the cart with it.
   */
  function propertyLine(anchor, row) {
    var named = function (node) {
      return String(node.textContent || "").indexOf(VISIBLE_PROPERTY) !== -1;
    };

    var definition = anchor.closest ? anchor.closest("dd") : null;

    if (definition && row.contains(definition)) {
      var term = definition.previousElementSibling;

      if (term && term.tagName === "DT" && named(term)) return [term, definition];
    }

    var node = anchor;

    for (var steps = 0; steps < 4; steps += 1) {
      node = node.parentElement;

      if (!node || node === row || !row.contains(node) || node.querySelector("img")) {
        return null;
      }

      if (!named(node)) continue;

      var rest = String(node.textContent || "")
        .replace(anchor.textContent || "", "")
        .replace(VISIBLE_PROPERTY, "")
        .replace(/[\s:：\-–—]/g, "");

      return rest === "" ? [node] : null;
    }

    return null;
  }

  var viewer = null;

  /**
   * The design, large, over the page. Closed by the button, by Escape, or by
   * clicking anywhere off the picture; focus goes back where it came from.
   */
  function showDesign(url, opener) {
    if (!url) return;

    hideDesign();

    var backdrop = document.createElement("div");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Your design");
    backdrop.style.cssText =
      "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;" +
      "justify-content:center;padding:24px;background:rgba(0,0,0,0.78);cursor:zoom-out;";

    var picture = document.createElement("img");
    picture.src = url;
    picture.alt = "Your design on the product";
    picture.style.cssText =
      "max-width:min(92vw,900px);max-height:88vh;width:auto;height:auto;" +
      "border-radius:8px;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,0.4);cursor:default;";

    var close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "Close and return to your cart");
    close.textContent = "\u00d7";
    close.style.cssText =
      "position:absolute;top:16px;right:16px;width:44px;height:44px;border:0;" +
      "border-radius:50%;background:#fff;color:#111;font-size:28px;line-height:1;cursor:pointer;";

    backdrop.appendChild(picture);
    backdrop.appendChild(close);

    backdrop.addEventListener("click", function (event) {
      if (event.target !== picture) hideDesign();
    });

    var onKey = function (event) {
      if (event.key === "Escape") hideDesign();
    };

    document.addEventListener("keydown", onKey);

    viewer = { node: backdrop, onKey: onKey, opener: opener };

    document.body.appendChild(backdrop);
    close.focus();
  }

  function hideDesign() {
    if (!viewer) return;

    document.removeEventListener("keydown", viewer.onKey);
    viewer.node.remove();

    var opener = viewer.opener;
    viewer = null;

    if (opener && opener.focus && document.contains(opener)) opener.focus();
  }

  /** Inside the product image block, the personalisation form or the customizer. */
  function insideOwnBlock(node) {
    return Boolean(
      node &&
        node.closest &&
        node.closest("[data-mtc-root], [data-mtcv-root], .mtcp, [class^='mtcp__']"),
    );
  }

  function onProductPage() {
    return /\/products\//.test((window.location && window.location.pathname) || "");
  }

  /** Whether the shopper can actually see an image in the cart. */
  function isShown(image) {
    // Zero for an image that is display:none, or inside something that is.
    if (!image.clientWidth || !image.clientHeight) return false;

    if (!window.getComputedStyle) return true;

    var style = window.getComputedStyle(image);

    // An empty opacity means "not reported", not "transparent".
    return style.visibility !== "hidden" && !(style.opacity !== "" && Number(style.opacity) === 0);
  }

  /**
   * Add the design as a thumbnail to a row that shows no picture.
   *
   * Some themes print no product image in the cart, or print one that stays
   * hidden, and then there is nothing to swap — the customer saw only the
   * design's long signed link. The thumbnail goes above the product title,
   * where a cart line's picture is expected.
   */
  function insertThumbnail(row, url) {
    var thumb = row.querySelector("img." + INSERTED_CLASS);

    if (!thumb) {
      thumb = document.createElement("img");
      thumb.className = INSERTED_CLASS;
      thumb.alt = "Your custom design";
      thumb.width = 80;
      thumb.height = 80;
      thumb.style.cssText =
        "display:block;width:80px;height:80px;object-fit:cover;" +
        "border-radius:6px;margin:0 0 8px;";

      var title = row.querySelector('a[href*="/products/"]');
      var anchor = row.querySelector('a[href*="' + ASSET_PATH + '"]');
      var before = title || anchor;

      if (before && before.parentElement) {
        before.parentElement.insertBefore(thumb, before);
      } else {
        row.insertBefore(thumb, row.firstChild);
      }
    }

    thumb.src = url;
    thumb.setAttribute("data-mtc-design", url);
  }

  /**
   * Swap using the design links the theme has already rendered.
   *
   * Returns how many lines were handled, so the caller knows whether the
   * fallback is needed at all.
   */
  function fromLinks() {
    var anchors = toArray(document.querySelectorAll('a[href*="' + ASSET_PATH + '"]'));

    return Promise.all(
      anchors.map(function (anchor) {
        var row = rowFor(anchor);

        return row ? paint(row, anchor.href) : false;
      }),
    ).then(function (results) {
      return results.filter(Boolean).length;
    });
  }

  /** Row lookup for the fallback path, by Shopify's own line key. */
  function findRowByKey(item, index) {
    var key = item.key;

    var selectors = [
      '[data-cart-item-key="' + key + '"]',
      '[data-line-item-key="' + key + '"]',
      '[data-key="' + key + '"]',
      '[data-variant-id="' + item.variant_id + '"]',
      '#CartItem-' + (index + 1),
      '#CartDrawer-Item-' + (index + 1)
    ];

    for (var i = 0; i < selectors.length; i += 1) {
      var found = document.querySelector(selectors[i]);
      if (found) return found;
    }

    var link = document.querySelector(
      'a[href*="/cart/change"][href*="line=' + (index + 1) + '"]',
    );

    if (link) {
      return link.closest("tr, li, .cart-item, .cart__row, [class*='cart-item']") || null;
    }

    var removeBtn = document.querySelector('cart-remove-button[data-index="' + (index + 1) + '"]');
    if (removeBtn) {
      return removeBtn.closest("tr, li, .cart-item, .cart__row, [class*='cart-item']") || null;
    }

    return null;
  }

  /**
   * The row for a cart item, located by the design link the theme rendered.
   *
   * The link is the most reliable row marker on the page — it is printed inside
   * the row it belongs to, whatever the theme calls its classes. So it is still
   * used, but only to say WHERE; what gets painted is the proxy url, not the
   * expiring address the link points at.
   */
  function rowForItem(item) {
    var href = (item.properties || {})[VISIBLE_PROPERTY];

    if (!href) return null;

    var anchors = toArray(document.querySelectorAll('a[href*="' + ASSET_PATH + '"]'));

    for (var i = 0; i < anchors.length; i += 1) {
      if (anchors[i].getAttribute("href") === href) return rowFor(anchors[i]);
    }

    // Fallback: if the theme renders it as plain text instead of a link.
    var filename = href.split('/').pop().split('?')[0];
    if (filename) {
      var elements = toArray(document.querySelectorAll('dd, span, div, p'));
      for (var j = 0; j < elements.length; j += 1) {
        if (elements[j].children.length === 0 && elements[j].textContent.indexOf(filename) !== -1) {
          var row = elements[j].closest("tr, li, .cart-item, .cart__row, [class*='cart-item']");
          if (row) return row;
        }
      }
    }

    return null;
  }

  /**
   * The primary path: the hidden customization id, served through the proxy.
   *
   * This is preferred over the rendered link because the link is a SIGNED,
   * EXPIRING url captured at the moment the design was approved, and it carries
   * the hostname the app answered on that day. Both go stale — a dev tunnel
   * changes on every restart, and a signed url expires on its own schedule.
   *
   * When that happens the link path does not fail loudly. It sets src to a dead
   * url and reports success, so the row is left showing nothing and the
   * fallback never runs. That was the bug: the swap was happening correctly,
   * onto an address that no longer resolved.
   *
   * The proxy path carries no hostname and no signature. It is resolved by
   * Shopify against whatever the app is currently reachable at, so it keeps
   * working across restarts and long after the signature would have lapsed.
   *
   * Returns how many rows were painted, so the caller knows whether to fall
   * back to the links at all.
   */
  function fromCart() {
    return fetch("/cart.js", { headers: { Accept: "application/json" } })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (cart) {
        if (!cart || !cart.items) return 0;

        var unmatched = [];

        var work = cart.items.map(function (item, index) {
          var id = (item.properties || {})[ID_PROPERTY];

          if (!id) return false;

          var url = proxyBase + "/preview-image/" + encodeURIComponent(id);
          // The line's own design link first: it is exact. The key lookup can
          // fall through to the variant id, which two personalised lines of the
          // same mug share — and both designs then landed on the first row.
          var row = rowForItem(item) || findRowByKey(item, index);

          if (!row) {
            unmatched.push(item.title || item.key);
            return false;
          }

          return paint(row, url);
        });

        // Only rows we could not FIND are reported here. A row we found but
        // could not paint has already said so, in `paint`, with the reason —
        // and saying it twice for one line reads like two separate faults.
        //
        // Silence was the worst part of this: "the embed is off", "the theme
        // was not matched" and "this line has no design" all looked identical
        // from a cart.
        if (unmatched.length && !warnedUnmatched) {
          warnedUnmatched = true;
          console.warn(
            "[MagikToon] Found a custom design for " +
              unmatched.length +
              " cart line(s) but could not locate the row in this theme: " +
              unmatched.join(", ") +
              ". The image was left as the theme rendered it.",
          );
        }

        return Promise.all(work).then(function (results) {
          return results.filter(Boolean).length;
        });
      })
      .catch(function () {
        // A cart showing the stock photo is the state we started in.
        return 0;
      });
  }

  var running = false;

  function apply() {
    if (running) return;

    running = true;

    // The proxy path first, because it is the one that keeps resolving. The
    // rendered links are only consulted when no line carried a customization
    // id — an older design, or a cart written before the id was recorded.
    fromCart()
      .then(function (painted) {
        return painted === 0 ? fromLinks() : painted;
      })
      .then(function () {
        running = false;
      })
      .catch(function () {
        // Never leave the guard stuck: a cart redraws constantly, and a run
        // that threw must not stop every run after it.
        running = false;
      });
  }

  /**
   * Carts redraw constantly — quantity changes, drawer opens, section renders.
   * Watching the document catches all of it without knowing the theme, and the
   * data-mtc-design guard stops the observer retriggering on its own writes.
   */
  function watch() {
    if (!window.MutationObserver) return;

    var pending = null;

    new MutationObserver(function () {
      window.clearTimeout(pending);
      pending = window.setTimeout(apply, 120);
    }).observe(document.body, { childList: true, subtree: true });
  }

  function start() {
    apply();
    watch();

    // Themes announce cart changes in their own ways; these two are common and
    // harmless to listen for when they never fire.
    document.addEventListener("cart:updated", apply);
    document.addEventListener("cart:refresh", apply);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
