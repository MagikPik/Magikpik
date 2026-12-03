/**
 * Which of Google's models the admin is offered.
 *
 * The fixture is the image-model slice of a real `ListModels` response, plus
 * the kinds of row that must be left out. Google lists one model under several
 * ids and marks none of them as an image model, so both rules are guesses made
 * from names — worth pinning down.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { missingModels, pickImageModels } from "../app/lib/model-catalog.js";

const GENERATE = ["generateContent", "countTokens", "batchGenerateContent"];

const LISTED = [
  { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-2.5-flash-image", displayName: "Nano Banana", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-3-pro-image-preview", displayName: "Nano Banana Pro", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-3-pro-image", displayName: "Nano Banana Pro", supportedGenerationMethods: GENERATE },
  { name: "models/nano-banana-pro-preview", displayName: "Nano Banana Pro", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-3.1-flash-image-preview", displayName: "Nano Banana 2", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-3.1-flash-image", displayName: "Nano Banana 2", supportedGenerationMethods: GENERATE },
  { name: "models/gemini-nano-banana-2.1", displayName: "Nano Banana 2.1", supportedGenerationMethods: GENERATE },
  { name: "models/imagen-4.0-generate-001", displayName: "Imagen 4", supportedGenerationMethods: ["predict"] },
  { name: "models/gemini-embedding-001", displayName: "Gemini Embedding", supportedGenerationMethods: ["embedContent"] },
];

test("only image models the app can call are offered", () => {
  const keys = pickImageModels(LISTED).map((model) => model.modelKey);

  assert.deepEqual(keys.sort(), [
    "gemini-2.5-flash-image",
    "gemini-3-pro-image",
    "gemini-3.1-flash-image",
    "gemini-nano-banana-2.1",
  ]);
});

test("a chat model is not mistaken for an image model", () => {
  const keys = pickImageModels(LISTED).map((model) => model.modelKey);

  assert.ok(!keys.includes("gemini-2.5-flash"));
});

test("a model the app cannot call with generateContent is left out", () => {
  // Imagen has "image" in its name but only offers `predict`.
  const keys = pickImageModels(LISTED).map((model) => model.modelKey);

  assert.ok(!keys.includes("imagen-4.0-generate-001"));
});

test("one model listed under three ids appears once, under its stable id", () => {
  const pro = pickImageModels(LISTED).filter((model) => model.name === "Nano Banana Pro");

  assert.equal(pro.length, 1);
  assert.equal(pro[0].modelKey, "gemini-3-pro-image");
});

test("a model that exists only as a preview is still offered", () => {
  // That is how a new model first appears.
  const picked = pickImageModels([
    { name: "models/gemini-4-flash-image-preview", displayName: "Nano Banana 3", supportedGenerationMethods: GENERATE },
  ]);

  assert.deepEqual(picked, [
    { modelKey: "gemini-4-flash-image-preview", name: "Nano Banana 3" },
  ]);
});

test("the model is named as Google names it", () => {
  const latest = pickImageModels(LISTED).find(
    (model) => model.modelKey === "gemini-nano-banana-2.1",
  );

  assert.equal(latest.name, "Nano Banana 2.1");
});

test("a malformed list yields nothing rather than throwing", () => {
  for (const bad of [null, undefined, "models", [{}], [{ name: "" }], [null]]) {
    assert.deepEqual(pickImageModels(bad), []);
  }
});

test("only models the shop does not already have are added", () => {
  const missing = missingModels(pickImageModels(LISTED), [
    "gemini-2.5-flash-image",
    "gemini-3.1-flash-image",
    "gemini-3-pro-image",
  ]);

  assert.deepEqual(missing, [
    { modelKey: "gemini-nano-banana-2.1", name: "Nano Banana 2.1" },
  ]);
});

test("a shop that has every model gets nothing added", () => {
  const catalog = pickImageModels(LISTED);

  assert.deepEqual(
    missingModels(catalog, catalog.map((model) => model.modelKey)),
    [],
  );
});
