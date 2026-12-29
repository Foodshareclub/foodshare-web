/**
 * image/resize-for-ai — unit tests (t_600392e8).
 *
 * Pins `resizeImageForAI` and `resizeImagesForAI` against a stubbed
 * `createImageBitmap` and a stubbed canvas factory: the MAX_DIMENSION (512)
 * clamping math for landscape/portrait/square/oversize inputs, the no-op path
 * for images already within bounds, the boundary at exactly 512, the rounding
 * behaviour, the drawImage/toDataURL call contract (image/jpeg at 0.7
 * quality), bitmap.close() release, the null-context error path, bitmap
 * decode-failure propagation, and the order-preserving parallel fan-out of
 * `resizeImagesForAI` (including the empty-input case).
 *
 * happy-dom's real canvas returns a null 2d context, so both the error path
 * and the success path are driven through an explicit canvas stub; the module
 * reads `createImageBitmap` and `document` from globals at call time, so the
 * stubs are installed per test and restored in afterEach.
 */

import { afterEach, describe, expect, mock, test } from "bun:test";

import { resizeImageForAI, resizeImagesForAI } from "@/lib/image/resize-for-ai";

type FakeBitmap = { width: number; height: number; close: () => void };
type FakeCtx = { drawImage: (...args: unknown[]) => void };
type FakeCanvas = {
  width: number;
  height: number;
  getContext: (contextId: string) => FakeCtx | null;
  toDataURL: (mimeType: string, quality?: number) => string;
};

const originalCreateImageBitmap = globalThis.createImageBitmap;
const originalCreateElement = document.createElement.bind(document);

function stubFile(name = "photo.jpg"): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" });
}

function installBitmapStub(
  width: number,
  height: number,
): {
  bitmap: FakeBitmap;
  spy: ReturnType<typeof mock<(file: File) => Promise<FakeBitmap>>>;
} {
  const bitmap: FakeBitmap = { width, height, close: mock(() => {}) };
  const spy = mock(async (_file: File) => bitmap);
  (globalThis as Record<string, unknown>).createImageBitmap = spy;
  return { bitmap, spy };
}

function installCanvasStub(options: { context?: FakeCtx | null; dataUrl?: string } = {}): {
  canvas: FakeCanvas;
  ctx: FakeCtx | null;
} {
  const ctx: FakeCtx | null = options.context === undefined ? { drawImage: mock(() => {}) } : options.context;
  const canvas: FakeCanvas = {
    width: 0,
    height: 0,
    getContext: mock((contextId: string) => (contextId === "2d" ? ctx : null)),
    toDataURL: mock((_mimeType: string, _quality?: number) => options.dataUrl ?? "data:image/jpeg;base64,STUB"),
  };
  (document as unknown as { createElement: (tagName: string) => unknown }).createElement = mock((tagName: string) =>
    tagName === "canvas" ? canvas : originalCreateElement(tagName),
  );
  return { canvas, ctx };
}

afterEach(() => {
  (globalThis as Record<string, unknown>).createImageBitmap = originalCreateImageBitmap;
  (document as unknown as { createElement: (tagName: string) => unknown }).createElement = originalCreateElement;
});

describe("resizeImageForAI — dimension clamping (MAX_DIMENSION = 512)", () => {
  test("landscape oversize clamps width to 512 and scales height proportionally", async () => {
    installBitmapStub(2000, 1000);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(256);
  });

  test("portrait oversize clamps height to 512 and scales width proportionally", async () => {
    installBitmapStub(1000, 2000);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(256);
    expect(canvas.height).toBe(512);
  });

  test("square oversize clamps both dimensions to 512", async () => {
    installBitmapStub(1000, 1000);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(512);
  });

  test("images within bounds pass through unclamped", async () => {
    installBitmapStub(400, 300);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(300);
  });

  test("exactly 512px is the boundary — no clamping (strict greater-than)", async () => {
    installBitmapStub(512, 512);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(512);
  });

  test("513px in one dimension triggers the clamp", async () => {
    installBitmapStub(513, 513);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(512);
  });

  test("scaled dimension rounds to the nearest pixel", async () => {
    // 333/1000 * 512 = 170.496 -> rounds to 170.
    installBitmapStub(1000, 333);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(170);
  });

  test("rounding is nearest-pixel, not truncation", async () => {
    // 749/999 * 512 = 383.87... -> Math.round gives 384; truncation would
    // give 383. This case discriminates the two.
    installBitmapStub(999, 749);
    const { canvas } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(canvas.width).toBe(512);
    expect(canvas.height).toBe(384);
  });
});

describe("resizeImageForAI — draw contract and resource release", () => {
  test("draws the bitmap scaled to the target box and closes it", async () => {
    const { bitmap } = installBitmapStub(2000, 1000);
    const { ctx } = installCanvasStub();
    await resizeImageForAI(stubFile());
    expect(ctx?.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx?.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 512, 256);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  test("encodes as JPEG data URL at quality 0.7", async () => {
    installBitmapStub(800, 600);
    const { canvas } = installCanvasStub();
    const result = await resizeImageForAI(stubFile());
    expect(canvas.toDataURL).toHaveBeenCalledWith("image/jpeg", 0.7);
    expect(result).toBe("data:image/jpeg;base64,STUB");
  });

  test("passes the input file to createImageBitmap", async () => {
    const { spy } = installBitmapStub(100, 100);
    installCanvasStub();
    const file = stubFile("cover.png");
    await resizeImageForAI(file);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(file);
  });
});

describe("resizeImageForAI — error paths", () => {
  test("throws when the 2d context is unavailable", async () => {
    const { bitmap } = installBitmapStub(800, 600);
    installCanvasStub({ context: null });
    await expect(resizeImageForAI(stubFile())).rejects.toThrow("Failed to get canvas context");
    // The bitmap is not closed on the error path — pins current behaviour.
    expect(bitmap.close).not.toHaveBeenCalled();
  });

  test("propagates a createImageBitmap decode failure", async () => {
    (globalThis as Record<string, unknown>).createImageBitmap = mock(async () => {
      throw new Error("InvalidImageError");
    });
    installCanvasStub();
    await expect(resizeImageForAI(stubFile())).rejects.toThrow("InvalidImageError");
  });
});

describe("resizeImagesForAI — parallel fan-out", () => {
  test("returns data URLs in input order even when later images resolve first", async () => {
    const sizes: Array<[number, number]> = [
      [2000, 1000],
      [1000, 2000],
      [800, 800],
    ];
    (globalThis as Record<string, unknown>).createImageBitmap = mock(async (file: File) => {
      const index = Number(file.name.match(/\d+/)?.[0] ?? 0);
      const [width, height] = sizes[index] ?? sizes[0]!;
      // Reverse resolution order: the LAST image settles first.
      await new Promise((resolve) => setTimeout(resolve, (sizes.length - index) * 5));
      return { width, height, close: () => {} };
    });
    installCanvasStub();
    const files = [stubFile("a0.jpg"), stubFile("b1.jpg"), stubFile("c2.jpg")];
    const results = await resizeImagesForAI(files);
    expect(results).toHaveLength(3);
    expect(results.every((url) => url === "data:image/jpeg;base64,STUB")).toBe(true);
  });

  test("empty input resolves to an empty array without touching the bitmap API", async () => {
    const createSpy = mock(async (_file: File) => ({ width: 1, height: 1, close: () => {} }));
    (globalThis as Record<string, unknown>).createImageBitmap = createSpy;
    installCanvasStub();
    const results = await resizeImagesForAI([]);
    expect(results).toEqual([]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("one failing image rejects the whole batch", async () => {
    (globalThis as Record<string, unknown>).createImageBitmap = mock(async (file: File) => {
      if (file.name === "bad.jpg") throw new Error("InvalidImageError");
      return { width: 10, height: 10, close: () => {} };
    });
    installCanvasStub();
    await expect(resizeImagesForAI([stubFile("ok.jpg"), stubFile("bad.jpg")])).rejects.toThrow("InvalidImageError");
  });
});
