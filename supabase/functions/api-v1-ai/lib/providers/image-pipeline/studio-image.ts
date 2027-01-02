import { Buffer } from "node:buffer";
import JPEG from "jpeg-js";

const MAX_WEBP_PIXELS = 4_000_000;
const WEBP_DECODER = "@jsquash/webp/decode.js";

let decoder: Promise<typeof import("@jsquash/webp/decode.js")["default"]> | undefined;

async function loadDecoder() {
  const { default: decode, init } = await import("@jsquash/webp/decode.js");
  const wasm = new URL("./codec/dec/webp_dec.wasm", import.meta.resolve(WEBP_DECODER));
  await init(await WebAssembly.compile(await Deno.readFile(wasm)));
  return decode;
}

type Dimensions = [width: number, height: number];

function codedDimensions(tag: string, chunk: Uint8Array): Dimensions {
  if (tag === "VP8L" && chunk.length >= 5 && chunk[0] === 0x2f) {
    return [
      1 + (chunk[1] | (chunk[2] & 0x3f) << 8),
      1 + (chunk[2] >>> 6 | chunk[3] << 2 | (chunk[4] & 0xf) << 10),
    ];
  }
  if (
    tag === "VP8 " && chunk.length >= 10 &&
    chunk[3] === 0x9d && chunk[4] === 1 && chunk[5] === 0x2a
  ) {
    return [
      chunk[6] | (chunk[7] & 0x3f) << 8,
      chunk[8] | (chunk[9] & 0x3f) << 8,
    ];
  }
  throw new Error("Unsupported WebP bitstream");
}

function webpDimensions(bytes: Uint8Array): Dimensions {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) {
    throw new Error("Invalid WebP container size");
  }

  let canvas: Dimensions | undefined;
  let coded: Dimensions | undefined;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const tag = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size;
    if (end + (size % 2) > bytes.length) throw new Error("Truncated WebP chunk");

    if (tag === "VP8X") {
      if (offset !== 12 || size !== 10 || (bytes[start] & 2)) {
        throw new Error("Unsupported WebP extended header");
      }
      canvas = [
        1 + (view.getUint32(start + 4, true) & 0xffffff),
        1 + (view.getUint32(start + 6, true) >>> 8),
      ];
    } else if (tag === "VP8 " || tag === "VP8L") {
      if (coded) throw new Error("Multiple WebP image chunks");
      coded = codedDimensions(tag, bytes.subarray(start, end));
    } else if (tag === "ANIM" || tag === "ANMF") {
      throw new Error("Animated WebP cannot be verified as a still image");
    }

    offset = end + (size % 2);
  }

  if (
    offset !== bytes.length || !coded || (canvas && (
      canvas[0] !== coded[0] || canvas[1] !== coded[1]
    ))
  ) {
    throw new Error("Invalid WebP image dimensions");
  }
  return coded;
}

export async function studioImageData(
  bytes: Uint8Array,
  format: "jpeg" | "png" | "webp",
): Promise<string> {
  if (format !== "webp") {
    return `data:image/${format};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  const [width, height] = webpDimensions(bytes);
  if (width === 0 || height === 0 || width * height > MAX_WEBP_PIXELS) {
    throw new Error("WebP exceeds Studio decode limits");
  }

  const decode = await (decoder ??= loadDecoder());
  const image = await decode(Uint8Array.from(bytes).buffer);
  if (image.width !== width || image.height !== height) {
    throw new Error("WebP dimensions differ from its header");
  }
  const jpeg = JPEG.encode(image, 85);
  return `data:image/jpeg;base64,${Buffer.from(jpeg.data).toString("base64")}`;
}
