import test from "node:test";
import assert from "node:assert/strict";

import { createStandInRegistry } from "../app/lib/mockup-stand-ins.js";

test("a temporary mockup stays itself until the real one arrives", () => {
  const registry = createStandInRegistry();
  const render = registry.open();

  registry.track(render, ["temp-front", "temp-side"]);

  assert.equal(registry.resolve("temp-front"), "temp-front");
});

test("once the real mockup arrives, every temporary one resolves to it", () => {
  const registry = createStandInRegistry();
  const render = registry.open();

  registry.track(render, ["temp-front", "temp-side"]);

  // The keys handed back are the ones to replace in designs already saved.
  assert.deepEqual(registry.complete(render, "real-front"), ["temp-front", "temp-side"]);
  assert.equal(registry.resolve("temp-front"), "real-front");
  assert.equal(registry.resolve("temp-side"), "real-front");
});

test("temporary mockups drawn after the real one arrived still resolve to it", () => {
  const registry = createStandInRegistry();
  const render = registry.open();

  registry.complete(render, "real-front");
  registry.track(render, ["temp-front"]);

  assert.equal(registry.resolve("temp-front"), "real-front");
});

test("one render's real mockup never replaces another render's temporary one", () => {
  const registry = createStandInRegistry();
  const first = registry.open();
  const second = registry.open();

  registry.track(first, ["temp-a"]);
  registry.track(second, ["temp-b"]);
  registry.complete(first, "real-a");

  assert.equal(registry.resolve("temp-b"), "temp-b");
});

test("a key that was never temporary, and a forgotten one, pass through", () => {
  const registry = createStandInRegistry();
  const render = registry.open();

  registry.track(render, ["temp-front"]);
  registry.complete(render, "real-front");
  registry.forget(render);

  assert.equal(registry.resolve("temp-front"), "temp-front");
  assert.equal(registry.resolve("real-front"), "real-front");
  assert.equal(registry.resolve(""), "");
});
