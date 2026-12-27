/**
 * cover-provenance — unit tests (t_600392e8).
 *
 * Pins every branch of `getCoverCredit`: the metadata/cover shape gates, the
 * `kind === "reference"` gate, the https-only `sourcePageUrl` gate, the
 * license text gate (markup stripping, trimming, 80-char cap), the artist
 * text handling (default 200-char cap), the https-only `licenseUrl` gate,
 * and the happy-path credit shape including the disclosure constant.
 *
 * The module is pure (no DOM, no network), so these are plain value tests.
 */

import { describe, expect, test } from "bun:test";

import { COVER_DISCLOSURE, getCoverCredit } from "@/lib/cover-provenance";

const HTTPS_PAGE = "https://commons.wikimedia.org/wiki/File:Example.jpg";
const HTTPS_LICENSE = "https://creativecommons.org/licenses/by-sa/4.0/";

function refCover(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "reference",
    sourcePageUrl: HTTPS_PAGE,
    license: "CC BY-SA 4.0",
    licenseUrl: HTTPS_LICENSE,
    artist: "Jane Doe",
    ...overrides,
  };
}

function metadataWith(cover: unknown): Record<string, unknown> {
  return { cover };
}

describe("COVER_DISCLOSURE", () => {
  test("pins the disclosure constant shown to users", () => {
    expect(COVER_DISCLOSURE).toBe("Reference image; not a photograph of the listed item");
  });
});

describe("getCoverCredit — metadata/cover shape gates", () => {
  test("returns null for null, undefined, and non-object metadata", () => {
    expect(getCoverCredit(null)).toBeNull();
    expect(getCoverCredit(undefined)).toBeNull();
    expect(getCoverCredit("metadata")).toBeNull();
    expect(getCoverCredit(42)).toBeNull();
    expect(getCoverCredit([])).toBeNull();
  });

  test("returns null when cover is missing or not an object", () => {
    expect(getCoverCredit({})).toBeNull();
    expect(getCoverCredit(metadataWith(undefined))).toBeNull();
    expect(getCoverCredit(metadataWith(null))).toBeNull();
    expect(getCoverCredit(metadataWith("reference"))).toBeNull();
    expect(getCoverCredit(metadataWith(7))).toBeNull();
    // An array passes typeof "object" but has no kind field.
    expect(getCoverCredit(metadataWith([]))).toBeNull();
  });
});

describe("getCoverCredit — kind gate", () => {
  test("returns null when kind is not exactly 'reference'", () => {
    expect(getCoverCredit(metadataWith(refCover({ kind: "photo" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ kind: "Reference" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ kind: undefined })))).toBeNull();
    expect(getCoverCredit(metadataWith({ sourcePageUrl: HTTPS_PAGE, license: "PD" }))).toBeNull();
  });
});

describe("getCoverCredit — sourcePageUrl gate (https only)", () => {
  test("returns null when sourcePageUrl is missing, non-string, or unparseable", () => {
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: undefined })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: "" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: 42 })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: "not a url" })))).toBeNull();
  });

  test("returns null for non-https protocols", () => {
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: "http://example.com/x.jpg" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: "ftp://example.com/x.jpg" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ sourcePageUrl: "data:image/png;base64,AAAA" })))).toBeNull();
  });

  test("keeps a valid https sourcePageUrl verbatim", () => {
    const credit = getCoverCredit(metadataWith(refCover()));
    expect(credit?.sourcePageUrl).toBe(HTTPS_PAGE);
  });
});

describe("getCoverCredit — license gate", () => {
  test("returns null when license is missing, non-string, or blank", () => {
    expect(getCoverCredit(metadataWith(refCover({ license: undefined })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ license: 42 })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ license: "" })))).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ license: "   " })))).toBeNull();
    // Markup-only license strips to empty text.
    expect(getCoverCredit(metadataWith(refCover({ license: "<br/>" })))).toBeNull();
  });

  test("strips HTML markup and trims whitespace", () => {
    const credit = getCoverCredit(metadataWith(refCover({ license: "  <b>CC BY-SA</b> 4.0  " })));
    expect(credit?.license).toBe("CC BY-SA 4.0");
  });

  test("caps the license at 80 characters", () => {
    const long = "L".repeat(81);
    const credit = getCoverCredit(metadataWith(refCover({ license: long })));
    expect(credit?.license).toBe("L".repeat(80));
    expect(credit?.license).toHaveLength(80);

    const exact = "M".repeat(80);
    expect(getCoverCredit(metadataWith(refCover({ license: exact })))?.license).toBe(exact);
  });
});

describe("getCoverCredit — artist handling", () => {
  test("returns null artist when missing, blank, or markup-only", () => {
    expect(getCoverCredit(metadataWith(refCover({ artist: undefined })))?.artist).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ artist: "" })))?.artist).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ artist: "  " })))?.artist).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ artist: "<i></i>" })))?.artist).toBeNull();
  });

  test("strips markup and trims the artist", () => {
    const credit = getCoverCredit(metadataWith(refCover({ artist: ' <a href="#">John</a> <i>Smith</i> ' })));
    expect(credit?.artist).toBe("John Smith");
  });

  test("caps the artist at 200 characters (default text cap)", () => {
    const credit = getCoverCredit(metadataWith(refCover({ artist: "A".repeat(201) })));
    expect(credit?.artist).toBe("A".repeat(200));
    expect(credit?.artist).toHaveLength(200);
  });
});

describe("getCoverCredit — licenseUrl gate (https only)", () => {
  test("is null when licenseUrl is missing, non-https, or unparseable", () => {
    expect(getCoverCredit(metadataWith(refCover({ licenseUrl: undefined })))?.licenseUrl).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ licenseUrl: "" })))?.licenseUrl).toBeNull();
    expect(
      getCoverCredit(metadataWith(refCover({ licenseUrl: "http://creativecommons.org/x" })))?.licenseUrl,
    ).toBeNull();
    expect(getCoverCredit(metadataWith(refCover({ licenseUrl: "nonsense" })))?.licenseUrl).toBeNull();
  });

  test("keeps a valid https licenseUrl", () => {
    const credit = getCoverCredit(metadataWith(refCover()));
    expect(credit?.licenseUrl).toBe(HTTPS_LICENSE);
  });
});

describe("getCoverCredit — happy path", () => {
  test("returns the full credit with the disclosure constant", () => {
    const credit = getCoverCredit(metadataWith(refCover()));
    expect(credit).toEqual({
      sourcePageUrl: HTTPS_PAGE,
      license: "CC BY-SA 4.0",
      licenseUrl: HTTPS_LICENSE,
      artist: "Jane Doe",
      disclosure: COVER_DISCLOSURE,
    });
  });

  test("works with only the required fields present", () => {
    const credit = getCoverCredit(
      metadataWith({
        kind: "reference",
        sourcePageUrl: HTTPS_PAGE,
        license: "Public domain",
      }),
    );
    expect(credit).toEqual({
      sourcePageUrl: HTTPS_PAGE,
      license: "Public domain",
      licenseUrl: null,
      artist: null,
      disclosure: COVER_DISCLOSURE,
    });
  });

  test("ignores unknown fields on the cover record", () => {
    const credit = getCoverCredit(metadataWith(refCover({ sha256: "abc123", width: 1024, unknownField: true })));
    expect(credit).not.toBeNull();
    expect(Object.keys(credit ?? {}).sort()).toEqual([
      "artist",
      "disclosure",
      "license",
      "licenseUrl",
      "sourcePageUrl",
    ]);
  });
});
