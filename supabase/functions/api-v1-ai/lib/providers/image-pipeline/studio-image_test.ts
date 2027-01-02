import { decodeBase64 } from "@std/encoding/base64";
import { assert, assertEquals, assertRejects } from "@std/assert";
import JPEG from "jpeg-js";
import { studioImageData } from "./studio-image.ts";

const LOSSLESS = "UklGRhwAAABXRUJQVlA4TA8AAAAvD8ADAAcQ/Y/+ByKi/wEA";
const LOSSY =
  "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoQABAAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=";

const EXTENDED =
  "UklGRmAAAABXRUJQVlA4WAoAAAAQAAAADwAADwAAQUxQSAoAAAABB1DkiAhERP8DVlA4IDAAAADQAQCdASoQABAAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=";

Deno.test("Studio receives JPEG for still WebP covers", async () => {
  for (const fixture of [LOSSLESS, LOSSY, EXTENDED]) {
    const result = await studioImageData(decodeBase64(fixture), "webp");
    assert(result.startsWith("data:image/jpeg;base64,"));
    const image = JPEG.decode(decodeBase64(result.split(",")[1]));
    assertEquals([image.width, image.height], [16, 16]);
    assert(image.data[0] > 240);
  }
});

Deno.test("Studio rejects a WebP cover whose coded dimensions exceed the limit", async () => {
  const oversized = decodeBase64(LOSSLESS);
  oversized.fill(0xff, 21, 24);
  await assertRejects(() => studioImageData(oversized, "webp"), Error, "decode limits");
});

Deno.test("Studio rejects inconsistent canvas dimensions and animation", async () => {
  const mismatched = decodeBase64(EXTENDED);
  mismatched[24] = 16;
  await assertRejects(() => studioImageData(mismatched, "webp"), Error, "dimensions");

  const animated = decodeBase64(EXTENDED);
  animated[20] |= 2;
  await assertRejects(() => studioImageData(animated, "webp"), Error, "extended header");
});
