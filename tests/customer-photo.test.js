import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { describeReport, preparePhoto } from "../app/lib/photo-prepare.server.js";

const picture = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: "#884422" } });

async function sizeOf(result) {
  const { width, height, format } = await sharp(
    Buffer.from(result.image.split(",")[1], "base64"),
  ).metadata();

  return { width, height, format };
}

test("a photo the phone cannot open comes back as a JPEG, the right way up", async () => {
  const sideways = await picture(400, 300).jpeg().withMetadata({ orientation: 6 }).toBuffer();

  assert.deepEqual(await sizeOf(await preparePhoto(sideways)), {
    width: 300,
    height: 400,
    format: "jpeg",
  });
});

test("a large photo is reduced to what the page itself would send", async () => {
  const result = await preparePhoto(await picture(4000, 3000).jpeg().toBuffer());

  assert.deepEqual(await sizeOf(result), { width: 3000, height: 2250, format: "jpeg" });
});

test("an empty upload is refused, as iPhones are known to send", async () => {
  assert.equal((await preparePhoto(Buffer.alloc(0))).ok, false);
  assert.equal((await preparePhoto(null)).ok, false);
  assert.equal((await preparePhoto(Buffer.from("not a picture"))).ok, false);
});

test("a report cannot forge extra log lines", () => {
  const line = describeReport({ reference: "A?\n[photo] fake", browser: "x".repeat(900) });

  assert.equal(line.includes("\n"), false);
  assert.ok(line.length < 500);
});
