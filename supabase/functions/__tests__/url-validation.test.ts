/**
 * Unit tests for `supabase/functions/_shared/url-validation.ts` — the SSRF
 * gate (sync validation, DNS resolution, pinned fetch).
 *
 * Harness: flat `Deno.test` + `@std/assert`, matching `ssrf-bypass.test.ts`
 * and `disposable-email.test.ts`. No `test-utils.ts` / fixtures / mocks:
 * this module imports nothing, so only IP-literal, `.invalid`, DNS-stubbed,
 * and local `Deno.serve` / raw-socket cases are used (plus one live
 * `example.com` DNS case, mirroring `ssrf-bypass.test.ts:73-77`).
 *
 * Run: `cd supabase/functions && deno test --allow-all --no-check __tests__/url-validation.test.ts`
 *
 * Coverage discipline (architect plan t_7cb01e4b, threat model t_b85bd278):
 * - Groups A–H cover every export through the public API only; the
 *   non-exported helpers (`isPrivateIp`, `parseIpv4Encoded`, …) are
 *   exercised indirectly via `validateUrl` / `resolveAndValidateUrl`.
 * - Section S pins *current* behaviour for the threat-model findings
 *   (F1–F9). Where current behaviour is insecure, the pin asserts what
 *   the code does today — loudly named "CURRENT" — and a companion
 *   `ignore: true` test asserts the desired behaviour, so the suite stays
 *   green on unpatched code while the gap is executable, not prose.
 *   A security fix must flip the pin to the desired outcome and un-ignore
 *   the companion test in the same change.
 * - Known dead branch (not tested, by design): `isSafeToFetch`'s
 *   `"URL could not be sanitized"` return is unreachable — any input that
 *   passes `validateUrl` parses in `sanitizeUrl` too.
 * - HTTPS happy path for `fetchPinned` is out of scope: it needs a
 *   trusted local TLS fixture, which does not exist in this repo.
 *   HTTPS is covered only by the connect-failure wrap.
 * - IPv4 range boundaries are tested on the DNS-stub path, not via URL
 *   literals: `validateUrl` rejects *every* dotted-quad literal (see
 *   F6), so literal boundaries would all collapse to one reason.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  fetchPinned,
  isSafeToFetch,
  resolveAndValidateUrl,
  sanitizeUrl,
  validateImageUrl,
  validateUrl,
} from "../_shared/url-validation.ts";

// ---------------------------------------------------------------------------
// Assertions / helpers
// ---------------------------------------------------------------------------

function expectValid(
  result: { valid: boolean; reason?: string; hostname?: string },
  hostname?: string,
): void {
  assertEquals(
    result.valid,
    true,
    `expected valid, got: ${JSON.stringify(result)}`,
  );
  if (hostname !== undefined) assertEquals(result.hostname, hostname);
  assertEquals(result.reason, undefined);
}

function expectInvalid(
  result: { valid: boolean; reason?: string; hostname?: string },
  reasonIncludes?: string,
): void {
  assertEquals(
    result.valid,
    false,
    `expected invalid, got: ${JSON.stringify(result)}`,
  );
  assert(
    typeof result.reason === "string" && result.reason.length > 0,
    "invalid results must carry a reason",
  );
  if (reasonIncludes !== undefined) {
    assertStringIncludes(result.reason!, reasonIncludes);
  }
}

// DNS stub — same shim pattern as `image-utils-ssrf.test.ts`: the repo
// tsrs shim lacks `Deno.resolveDns` at the type level, so the property is
// reached through a cast; the real Deno runtime provides it.
const denoShim = Deno as unknown as {
  resolveDns?: (_name: string, _type: "A" | "AAAA") => Promise<string[]>;
};

function stubDns(records: Partial<Record<"A" | "AAAA", string[]>>): () => void {
  const original = denoShim.resolveDns;
  denoShim.resolveDns =
    ((_name: string, _type: "A" | "AAAA") => Promise.resolve(records[_type] ?? [])) as NonNullable<
      typeof denoShim.resolveDns
    >;
  return () => {
    denoShim.resolveDns = original;
  };
}

function stubDnsThrowing(): () => void {
  const original = denoShim.resolveDns;
  denoShim.resolveDns = (() => Promise.reject(new Error("NXDOMAIN"))) as NonNullable<
    typeof denoShim.resolveDns
  >;
  return () => {
    denoShim.resolveDns = original;
  };
}

/** Start a local HTTP server on an ephemeral port; always shut it down. */
async function withLocalServer(
  handler: (req: Request) => Response | Promise<Response>,
  fn: (port: number) => Promise<void>,
): Promise<void> {
  const ac = new AbortController();
  let resolvePort: (p: number) => void;
  const portPromise = new Promise<number>((r) => (resolvePort = r));
  const server = Deno.serve(
    { port: 0, signal: ac.signal, onListen: ({ port }) => resolvePort(port) },
    handler,
  );
  const port = await portPromise;
  try {
    await fn(port);
  } finally {
    ac.abort();
    await server.finished;
  }
}

/** Raw listener via a cast: the repo tsrs shim lacks `Deno.listen` /
 *  `Deno.NetAddr` at the type level (same situation as `resolveDns`
 *  above); the real Deno runtime provides both. */
interface RawListener {
  addr: { port: number };
  accept(): Promise<Deno.Conn>;
  close(): void;
}
const denoNet = Deno as unknown as {
  listen(opts: { hostname: string; port: number }): RawListener;
};

/** Raw-socket server (for premature-close / silent-peer cases `Deno.serve`
 *  cannot express). The handler owns the accepted connection; the wrapper
 *  closes it afterwards. */
async function withRawServer(
  handler: (conn: Deno.Conn) => Promise<void>,
  fn: (port: number) => Promise<void>,
): Promise<void> {
  const listener = denoNet.listen({ hostname: "127.0.0.1", port: 0 });
  const port = listener.addr.port;
  const accepting = (async () => {
    try {
      const conn = await listener.accept();
      try {
        await handler(conn);
      } finally {
        conn.close();
      }
    } catch {
      // Listener closed during cleanup — nothing to accept.
    }
  })();
  try {
    await fn(port);
  } finally {
    listener.close();
    await accepting;
  }
}

async function closedPort(): Promise<number> {
  const listener = denoNet.listen({ hostname: "127.0.0.1", port: 0 });
  const port = listener.addr.port;
  listener.close();
  return port;
}

// ===========================================================================
// A. validateUrl — happy path
// ===========================================================================

Deno.test("A: validateUrl accepts a plain https URL and returns its hostname", () => {
  assertEquals(validateUrl("https://example.com/"), {
    valid: true,
    hostname: "example.com",
  });
});

Deno.test("A: validateUrl accepts an explicit non-suspicious port, path and query", () => {
  expectValid(validateUrl("https://example.com:8443/path?q=1"), "example.com");
  expectValid(validateUrl("https://example.com:8080/"), "example.com");
});

Deno.test("A: validateUrl accepts http by default (allowHttp defaults to true)", () => {
  // Pinned quirk: the JSDoc on UrlValidationOptions says allowHttp
  // defaults to false for production; the destructuring default is `true`.
  expectValid(validateUrl("http://example.com/"), "example.com");
});

Deno.test("A: validateUrl accepts https when allowHttp is false", () => {
  expectValid(validateUrl("https://example.com/", { allowHttp: false }));
});

Deno.test("A: validateUrl lowercases the hostname via the URL parser", () => {
  expectValid(validateUrl("https://EXAMPLE.COM/Path"), "example.com");
});

Deno.test("A: validateUrl accepts a URL of exactly the default maxLength (2048)", () => {
  const base = "https://example.com/";
  const url = base + "a".repeat(2048 - base.length);
  assertEquals(url.length, 2048);
  expectValid(validateUrl(url), "example.com");
});

Deno.test("A: validateUrl accepts a URL of exactly a custom maxLength", () => {
  // "https://example.com/" is 20 chars.
  expectValid(validateUrl("https://example.com/", { maxLength: 20 }));
});

Deno.test("A: validateUrl accepts WHATWG-normalized forms that land on a public host", () => {
  // `http:example.com` and padded URLs parse to a normal https/http host.
  expectValid(validateUrl("http:example.com"), "example.com");
  expectValid(validateUrl("  https://example.com/  "), "example.com");
});

// ===========================================================================
// B. validateUrl — invalid input
// ===========================================================================

Deno.test("B: validateUrl rejects empty and unparseable input", () => {
  for (const bad of ["", "not a url", "//example.com/", "http://", "https://"]) {
    expectInvalid(validateUrl(bad), "Invalid URL format");
  }
});

Deno.test("B: validateUrl rejects non-http(s) schemes", () => {
  expectInvalid(validateUrl("ftp://example.com/"), "Scheme 'ftp:' not allowed");
  expectInvalid(validateUrl("file:///etc/passwd"), "Scheme 'file:' not allowed");
  expectInvalid(
    validateUrl("javascript:alert(1)"),
    "Scheme 'javascript:' not allowed",
  );
  expectInvalid(validateUrl("data:text/html,hi"), "Scheme 'data:' not allowed");
});

Deno.test("B: validateUrl rejects http when allowHttp is false", () => {
  expectInvalid(
    validateUrl("http://example.com/", { allowHttp: false }),
    "HTTP not allowed, use HTTPS",
  );
});

Deno.test("B: validateUrl rejects embedded credentials", () => {
  expectInvalid(
    validateUrl("https://user:pass@example.com/"),
    "URL credentials not allowed",
  );
  expectInvalid(
    validateUrl("https://user@example.com/"),
    "URL credentials not allowed",
  );
  expectInvalid(
    validateUrl("https://:pass@example.com/"),
    "URL credentials not allowed",
  );
});

Deno.test("B: validateUrl accepts an empty userinfo marker (pinned quirk)", () => {
  // `https://@example.com/` has neither username nor password, so the
  // credential check does not fire. Pin, do not bless.
  expectValid(validateUrl("https://@example.com/"), "example.com");
});

Deno.test("B: validateUrl rejects localhost and loopback literals", () => {
  expectInvalid(validateUrl("https://localhost/"), "Localhost not allowed");
  expectInvalid(validateUrl("https://127.0.0.1/"), "Localhost not allowed");
  expectInvalid(validateUrl("https://0.0.0.0/"), "Localhost not allowed");
  expectInvalid(validateUrl("https://[::1]/"), "Localhost not allowed");
  // Case-insensitive via the URL parser.
  expectInvalid(validateUrl("https://LOCALHOST/"), "Localhost not allowed");
});

Deno.test("B: validateUrl rejects blocked metadata / cluster / container hostnames", () => {
  for (
    const host of [
      "metadata.google.internal",
      "metadata.goog",
      "kubernetes.default",
      "kubernetes.default.svc",
      "host.docker.internal",
      "host.containers.internal",
      "169.254.169.254",
    ]
  ) {
    expectInvalid(validateUrl(`https://${host}/`), "Hostname is blocked");
  }
});

Deno.test("B: validateUrl honours additionalBlockedHostnames exactly", () => {
  expectInvalid(
    validateUrl("https://evil.example/", {
      additionalBlockedHostnames: ["evil.example"],
    }),
    "Hostname is blocked",
  );
  // Case-insensitive on both sides (parser lowercases the host).
  expectInvalid(
    validateUrl("https://EVIL.EXAMPLE/", {
      additionalBlockedHostnames: ["evil.example"],
    }),
    "Hostname is blocked",
  );
  // No suffix matching: a host merely containing the blocked name passes.
  expectValid(
    validateUrl("https://evil.example.evil.test/", {
      additionalBlockedHostnames: ["evil.example"],
    }),
  );
});

Deno.test("B: validateUrl rejects numeric-rebinding hostname shapes", () => {
  expectInvalid(validateUrl("https://127-0-0-1.example/"), "Hostname is blocked");
  expectInvalid(validateUrl("https://127_0_0_1.example/"), "Hostname is blocked");
});

Deno.test("B: validateUrl rejects private IP literals", () => {
  for (
    const host of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1"]
  ) {
    expectInvalid(validateUrl(`https://${host}/`), "Hostname is blocked");
  }
});

Deno.test("B: validateUrl rejects encoded/short loopback forms after WHATWG canonicalization", () => {
  // The parser canonicalizes each of these to 127.0.0.1 before any
  // application check runs — assert the canonicalized reason.
  for (
    const url of [
      "https://2130706433/",
      "https://0x7f000001/",
      "https://0177.0.0.1/",
      "https://127.1/",
      "https://127.0.1/",
      "https://%31%32%37.0.0.1/",
      "https://%6cocalhost/",
      "https://ｌocalhost/",
      "http:\\\\127.0.0.1",
      "http:////127.0.0.1",
    ]
  ) {
    expectInvalid(validateUrl(url), "Localhost not allowed");
  }
});

// ===========================================================================
// C. validateUrl — boundaries
// ===========================================================================

Deno.test("C: validateUrl rejects a URL one char over the default maxLength", () => {
  const base = "https://example.com/";
  const url = base + "a".repeat(2049 - base.length);
  assertEquals(url.length, 2049);
  expectInvalid(validateUrl(url), "URL exceeds maximum length of 2048");
});

Deno.test("C: validateUrl rejects a URL one char over a custom maxLength", () => {
  expectInvalid(
    validateUrl("https://example.com/", { maxLength: 19 }),
    "URL exceeds maximum length of 19",
  );
});

Deno.test("C: validateUrl rejects an out-of-range port at parse time", () => {
  expectInvalid(validateUrl("https://example.com:99999/"), "Invalid URL format");
});

Deno.test("C: validateUrl rejects private/ULA/documentation IPv6 literals", () => {
  for (
    const host of ["[fe80::1]", "[fd00::1]", "[2001:db8::1]", "[::]", "[::7f00:1]"]
  ) {
    expectInvalid(validateUrl(`https://${host}/`), "Hostname is blocked");
  }
  // IPv6 zone IDs are a parse failure in Deno, not a private-IP hit.
  expectInvalid(validateUrl("https://[fe80::1%25eth0]/"), "Invalid URL format");
});

Deno.test("C: validateUrl accepts public IPv6 literals (no DNS at this layer)", () => {
  expectValid(validateUrl("https://[2606:4700:4700::1111]/"));
  expectValid(validateUrl("https://[2001:4860:4860::8888]/"));
  // IPv4-mapped public address, canonicalized to hex groups by the parser.
  expectValid(validateUrl("https://[::ffff:8.8.8.8]/"));
});

// ===========================================================================
// D. validateImageUrl
// ===========================================================================

Deno.test("D: validateImageUrl accepts image extensions, case-insensitively", () => {
  expectValid(validateImageUrl("https://example.com/photo.JPG"));
  expectValid(validateImageUrl("https://example.com/photo.jpeg"));
  expectValid(validateImageUrl("https://example.com/pic.png"));
  expectValid(validateImageUrl("https://example.com/pic.svg"));
});

Deno.test("D: validateImageUrl checks the pathname only (query is ignored)", () => {
  expectValid(validateImageUrl("https://example.com/photo.jpg?size=large"));
  // `.jpg` in the query does not rescue a path-less URL.
  expectInvalid(
    validateImageUrl("https://example.com/dl?file=x.jpg"),
    "URL does not appear to be an image",
  );
});

Deno.test("D: validateImageUrl accepts known image hosts without an extension", () => {
  expectValid(validateImageUrl("https://cloudinary.com/abc"));
  expectValid(validateImageUrl("https://imgix.net/x"));
  expectValid(validateImageUrl("https://images.foodshare.app/x"));
  // Fallback env defaults (no CDN_DOMAIN / SITE_DOMAIN set in this repo).
  expectValid(validateImageUrl("https://cdn.foodshare.club/abc"));
  expectValid(validateImageUrl("https://foodshare.club/abc"));
});

Deno.test("D: validateImageUrl matches known hosts exactly, not by suffix", () => {
  expectInvalid(
    validateImageUrl("https://attacker.cloudinary.com/x"),
    "URL does not appear to be an image",
  );
});

Deno.test("D: validateImageUrl accepts image-like path patterns", () => {
  expectValid(validateImageUrl("https://example.com/media/123"));
  expectValid(validateImageUrl("https://example.com/a/b/avatar"));
  // Pinned plausibility rule: any `/image` substring qualifies, whatever
  // the extension. Documented, not endorsed.
  expectValid(validateImageUrl("https://evil.com/x/image-foo.txt"));
});

Deno.test("D: validateImageUrl rejects non-image URLs", () => {
  expectInvalid(
    validateImageUrl("https://example.com/page.html"),
    "URL does not appear to be an image",
  );
  expectInvalid(
    validateImageUrl("https://example.com/file.jpg.evil"),
    "URL does not appear to be an image",
  );
});

Deno.test("D: validateImageUrl delegates to validateUrl first", () => {
  expectInvalid(
    validateImageUrl("ftp://example.com/x.jpg"),
    "Scheme 'ftp:' not allowed",
  );
  expectInvalid(
    validateImageUrl("https://user@example.com/x.jpg"),
    "URL credentials not allowed",
  );
  expectInvalid(
    validateImageUrl("http://example.com/x.jpg", { allowHttp: false }),
    "HTTP not allowed, use HTTPS",
  );
});

Deno.test("D: validateImageUrl accepts http by default (inherited allowHttp)", () => {
  expectValid(validateImageUrl("http://example.com/pic.jpg"));
});

Deno.test("D: validateImageUrl reads CDN_DOMAIN / SITE_DOMAIN at call time", () => {
  const prevCdn = Deno.env.get("CDN_DOMAIN");
  const prevSite = Deno.env.get("SITE_DOMAIN");
  try {
    Deno.env.set("CDN_DOMAIN", "cdn.test");
    Deno.env.delete("SITE_DOMAIN");
    expectValid(validateImageUrl("https://cdn.test/abc"));
    expectInvalid(
      validateImageUrl("https://site.test/abc"),
      "URL does not appear to be an image",
    );

    Deno.env.delete("CDN_DOMAIN");
    Deno.env.set("SITE_DOMAIN", "site.test");
    expectInvalid(
      validateImageUrl("https://cdn.test/abc"),
      "URL does not appear to be an image",
    );
    expectValid(validateImageUrl("https://site.test/abc"));
  } finally {
    if (prevCdn === undefined) Deno.env.delete("CDN_DOMAIN");
    else Deno.env.set("CDN_DOMAIN", prevCdn);
    if (prevSite === undefined) Deno.env.delete("SITE_DOMAIN");
    else Deno.env.set("SITE_DOMAIN", prevSite);
  }
});

// ===========================================================================
// E. sanitizeUrl
// ===========================================================================

Deno.test("E: sanitizeUrl strips credentials and preserves the rest", () => {
  assertEquals(
    sanitizeUrl("https://user:pass@example.com/a?b=1"),
    "https://example.com/a?b=1",
  );
  assertEquals(sanitizeUrl("https://user@example.com/a"), "https://example.com/a");
});

Deno.test("E: sanitizeUrl returns http URLs unchanged", () => {
  assertEquals(sanitizeUrl("http://example.com/"), "http://example.com/");
});

Deno.test("E: sanitizeUrl normalizes a bare host with a trailing slash", () => {
  assertEquals(sanitizeUrl("https://example.com"), "https://example.com/");
});

Deno.test("E: sanitizeUrl returns null for non-http(s) schemes and garbage", () => {
  assertEquals(sanitizeUrl("ftp://example.com/"), null);
  assertEquals(sanitizeUrl("javascript:alert(1)"), null);
  assertEquals(sanitizeUrl("garbage"), null);
  assertEquals(sanitizeUrl(""), null);
});

Deno.test("E: sanitizeUrl is NOT a safety check (pinned quirk)", () => {
  // Sanitization only strips credentials and enforces the scheme; it
  // does not block private / metadata hosts. Callers must validate.
  assertEquals(sanitizeUrl("https://127.0.0.1/"), "https://127.0.0.1/");
  assertEquals(
    sanitizeUrl("https://169.254.169.254/latest/meta-data/"),
    "https://169.254.169.254/latest/meta-data/",
  );
  assertEquals(sanitizeUrl("https://localhost/admin"), "https://localhost/admin");
});

// ===========================================================================
// F. isSafeToFetch
// ===========================================================================

Deno.test("F: isSafeToFetch returns safe + sanitizedUrl for a valid https URL", () => {
  assertEquals(isSafeToFetch("https://example.com/"), {
    safe: true,
    sanitizedUrl: "https://example.com/",
  });
});

Deno.test("F: isSafeToFetch propagates validateUrl reasons", () => {
  assertEquals(isSafeToFetch("ftp://example.com/"), {
    safe: false,
    reason: "Scheme 'ftp:' not allowed",
  });
  assertEquals(isSafeToFetch("https://user@example.com/"), {
    safe: false,
    reason: "URL credentials not allowed",
  });
  assertEquals(isSafeToFetch("https://127.0.0.1/"), {
    safe: false,
    reason: "Localhost not allowed",
  });
  assertEquals(isSafeToFetch("http://example.com/", { allowHttp: false }), {
    safe: false,
    reason: "HTTP not allowed, use HTTPS",
  });
});

Deno.test("F: isSafeToFetch sanitizes a bare host on success", () => {
  assertEquals(isSafeToFetch("https://example.com"), {
    safe: true,
    sanitizedUrl: "https://example.com/",
  });
});

// ===========================================================================
// G. resolveAndValidateUrl
// ===========================================================================

Deno.test("G: resolveAndValidateUrl accepts a public IPv6 literal without DNS", async () => {
  const r = await resolveAndValidateUrl("https://[2606:4700:4700::1111]/");
  assertEquals(r.valid, true);
  assertEquals(r.resolvedIps, ["2606:4700:4700::1111"]);
});

Deno.test("G: resolveAndValidateUrl unwraps a public IPv4-mapped IPv6 literal", async () => {
  const r = await resolveAndValidateUrl("https://[::ffff:8.8.8.8]/");
  assertEquals(r.valid, true);
  assertEquals(r.resolvedIps, ["8.8.8.8"]);
});

Deno.test("G: resolveAndValidateUrl rejects a private IPv6 literal at the validateUrl gate", async () => {
  // Gate fires first: the reason is the sync one, not "Resolved IP …".
  expectInvalid(
    await resolveAndValidateUrl("https://[fe80::1]/"),
    "Hostname is blocked",
  );
  expectInvalid(
    await resolveAndValidateUrl("https://[::ffff:a9fe:a9fe]/"),
    "Hostname is blocked",
  );
});

Deno.test("G: resolveAndValidateUrl rejects DNS answers in private ranges (stubbed)", async () => {
  const restore = stubDns({ A: ["10.1.2.3"] });
  try {
    const r = await resolveAndValidateUrl("https://host.example/");
    expectInvalid(r, "Resolved IP 10.1.2.3 is private/internal");
    assertEquals(r.hostname, "host.example");
  } finally {
    restore();
  }
});

Deno.test("G: DNS-stubbed IPv4 range boundaries match PRIVATE_IP_RANGES", async () => {
  // [ip, valid] — edges of 172.16/12, 100.64/10, 192.0.0/24, TEST-NETs,
  // multicast, and the public neighbours on each side.
  const cases: [string, boolean][] = [
    ["172.15.0.1", true],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["172.32.0.1", true],
    ["100.63.0.1", true],
    ["100.64.0.1", false],
    ["100.127.255.255", false],
    ["100.128.0.1", true],
    ["192.0.0.1", false],
    ["192.0.1.255", true], // range is 192.0.0.0–192.0.0.255 only
    ["192.0.2.1", false],
    ["192.0.3.1", true],
    ["198.51.100.1", false],
    ["203.0.113.1", false],
    ["224.0.0.1", false],
    ["8.8.8.8", true],
    ["93.184.216.34", true],
  ];
  for (const [ip, valid] of cases) {
    const restore = stubDns({ A: [ip] });
    try {
      const r = await resolveAndValidateUrl("https://host.example/");
      assertEquals(r.valid, valid, `DNS answer ${ip}: ${JSON.stringify(r)}`);
      if (valid) assertEquals(r.resolvedIps, [ip]);
      else assertStringIncludes(r.reason ?? "", "is private/internal");
    } finally {
      restore();
    }
  }
});

Deno.test("G: resolveAndValidateUrl rejects if ANY answer is private (A and AAAA)", async () => {
  let restore = stubDns({ A: ["8.8.8.8", "10.0.0.1"] });
  try {
    expectInvalid(
      await resolveAndValidateUrl("https://host.example/"),
      "Resolved IP 10.0.0.1 is private/internal",
    );
  } finally {
    restore();
  }
  restore = stubDns({ A: ["8.8.8.8"], AAAA: ["::1"] });
  try {
    expectInvalid(
      await resolveAndValidateUrl("https://host.example/"),
      "Resolved IP ::1 is private/internal",
    );
  } finally {
    restore();
  }
});

Deno.test("G: resolveAndValidateUrl returns A + AAAA and a pinned URL for a public host", async () => {
  const restore = stubDns({
    A: ["8.8.8.8"],
    AAAA: ["2606:4700:4700::1111"],
  });
  try {
    const r = await resolveAndValidateUrl("https://host.example/path?q=1");
    assertEquals(r.valid, true);
    assertEquals(r.resolvedIps, ["8.8.8.8", "2606:4700:4700::1111"]);
    assertEquals(r.pinnedUrl, "https://8.8.8.8/path?q=1");
  } finally {
    restore();
  }
});

Deno.test("G: resolveAndValidateUrl rejects an encoded DNS answer (decimal loopback)", async () => {
  const restore = stubDns({ A: ["2130706433"] });
  try {
    expectInvalid(
      await resolveAndValidateUrl("https://host.example/"),
      "Resolved IP 2130706433 is private/internal",
    );
  } finally {
    restore();
  }
});

Deno.test("G: resolveAndValidateUrl reports DNS failure without resolving", async () => {
  // RFC 2606 reserved TLD: NXDOMAIN on any conforming resolver.
  expectInvalid(
    await resolveAndValidateUrl("https://nonexistent-xyz.invalid/"),
    "DNS resolution failed",
  );
  const restore = stubDnsThrowing();
  try {
    expectInvalid(
      await resolveAndValidateUrl("https://host.example/"),
      "DNS resolution failed",
    );
  } finally {
    restore();
  }
  const emptyRestore = stubDns({ A: [], AAAA: [] });
  try {
    expectInvalid(
      await resolveAndValidateUrl("https://host.example/"),
      "DNS resolution failed",
    );
  } finally {
    emptyRestore();
  }
});

Deno.test("G: resolveAndValidateUrl runs the validateUrl gate before any DNS", async () => {
  expectInvalid(
    await resolveAndValidateUrl("https://user@example.com/"),
    "URL credentials not allowed",
  );
  expectInvalid(
    await resolveAndValidateUrl("https://example.com:22/"),
    "Port 22 is not allowed for external requests",
  );
  expectInvalid(
    await resolveAndValidateUrl("ftp://example.com/"),
    "Scheme 'ftp:' not allowed",
  );
});

Deno.test("G: a valid resolveAndValidateUrl return always carries resolvedIps (fail-closed)", async () => {
  const restore = stubDns({ A: ["93.184.216.34"] });
  try {
    const r = await resolveAndValidateUrl("https://host.example/");
    assertEquals(r.valid, true);
    assert(Array.isArray(r.resolvedIps) && r.resolvedIps.length > 0);
  } finally {
    restore();
  }
});

Deno.test("G: resolveAndValidateUrl passes a live public host (example.com)", async () => {
  // Mirrors ssrf-bypass.test.ts:73-77. Addresses vary; only the
  // invariants are asserted.
  const r = await resolveAndValidateUrl("https://example.com/");
  assertEquals(r.valid, true, `example.com should pass, got: ${r.reason}`);
  assert(Array.isArray(r.resolvedIps) && r.resolvedIps.length > 0);
  assertStringIncludes(r.pinnedUrl ?? "", r.resolvedIps![0]);
});

// ===========================================================================
// H. fetchPinned (local servers only)
// ===========================================================================

Deno.test("H: fetchPinned connects to the pinned IP, not the hostname (pin proof)", async () => {
  await withLocalServer(
    () => new Response("PINNED-TARGET-OK", { status: 200 }),
    async (port) => {
      // *.invalid cannot resolve; only the direct pin can reach it.
      const resp = await fetchPinned(
        `http://nonresolvable-host.invalid:${port}/`,
        "127.0.0.1",
        { timeout: 5_000 },
      );
      assertEquals(resp.status, 200);
      assertEquals(await resp.text(), "PINNED-TARGET-OK");
    },
  );
});

Deno.test("H: fetchPinned forwards method path, query and custom headers, and rewrites content-length", async () => {
  let captured: { url: string; host: string | null; custom: string | null } | undefined;
  await withLocalServer(
    (req) => {
      captured = {
        url: req.url,
        host: req.headers.get("host"),
        custom: req.headers.get("x-custom"),
      };
      return new Response("hello", {
        status: 201,
        headers: { "x-server": "yes" },
      });
    },
    async (port) => {
      const resp = await fetchPinned(
        `http://echo.invalid:${port}/path?q=1`,
        "127.0.0.1",
        { timeout: 5_000, headers: { "X-Custom": "pinned-value" } },
      );
      assertEquals(resp.status, 201);
      assertEquals(await resp.text(), "hello");
      assertEquals(resp.headers.get("x-server"), "yes");
      assertEquals(resp.headers.get("content-length"), "5");
      assertEquals(captured?.url, `http://echo.invalid:${port}/path?q=1`);
      assertEquals(captured?.host, `echo.invalid:${port}`);
      assertEquals(captured?.custom, "pinned-value");
    },
  );
});

Deno.test("H: fetchPinned wraps a connect failure with the hostname", async () => {
  const port = await closedPort();
  await assertRejects(
    () => fetchPinned(`http://closed.invalid:${port}/`, "127.0.0.1", { timeout: 2_000 }),
    Error,
    "Pinned connect failed for closed.invalid",
  );
});

Deno.test("H: fetchPinned wraps an https connect failure the same way", async () => {
  const port = await closedPort();
  await assertRejects(
    () => fetchPinned(`https://closed.invalid:${port}/`, "127.0.0.1", { timeout: 2_000 }),
    Error,
    "Pinned connect failed for closed.invalid",
  );
});

Deno.test("H: fetchPinned throws a raw TypeError for a malformed URL (pinned)", async () => {
  // `new URL()` runs before any try/catch in fetchPinned.
  await assertRejects(
    () => fetchPinned("not a url", "127.0.0.1"),
    TypeError,
    "Invalid URL",
  );
});

Deno.test("H: fetchPinned rejects redirects instead of following them", async () => {
  await withLocalServer(
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/" },
      }),
    async (port) => {
      await assertRejects(
        () => fetchPinned(`http://redirect.invalid:${port}/`, "127.0.0.1", { timeout: 5_000 }),
        Error,
        "Redirect not allowed (HTTP 302)",
      );
    },
  );
});

Deno.test("H: fetchPinned refuses a declared content-length over maxBytes before buffering", async () => {
  await withLocalServer(
    () => new Response(new Uint8Array(10_000).fill(0x61), { status: 200 }),
    async (port) => {
      await assertRejects(
        () =>
          fetchPinned(`http://big.invalid:${port}/`, "127.0.0.1", {
            timeout: 5_000,
            maxBytes: 1024,
          }),
        Error,
        "Response exceeds byte cap (1024 bytes)",
      );
    },
  );
});

Deno.test("H: fetchPinned enforces maxBytes mid-read on a chunked body", async () => {
  await withLocalServer(
    () => {
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 20; i++) {
            controller.enqueue(new Uint8Array(1024).fill(0x61));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    },
    async (port) => {
      await assertRejects(
        () =>
          fetchPinned(`http://chunked.invalid:${port}/`, "127.0.0.1", {
            timeout: 5_000,
            maxBytes: 4096,
          }),
        Error,
        "Response exceeds byte cap (4096 bytes)",
      );
    },
  );
});

Deno.test("H: fetchPinned deadline fires on a silent peer", async () => {
  await withRawServer(
    async (conn) => {
      // Read the request, then stay silent until the deadline closes us.
      const buf = new Uint8Array(8192);
      while ((await conn.read(buf)) !== null) {
        // drain
      }
    },
    async (port) => {
      await assertRejects(
        () =>
          fetchPinned(`http://silent.invalid:${port}/`, "127.0.0.1", {
            timeout: 10_000,
            deadlineMs: 200,
          }),
        Error,
        "Fetch deadline exceeded (200ms)",
      );
    },
  );
});

Deno.test("H: fetchPinned throws when the connection closes before the body completes", async () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  await withRawServer(
    async (conn) => {
      // Consume the request first: closing with unread bytes in the
      // receive buffer produces a RST, not the clean EOF under test.
      let received = "";
      const buf = new Uint8Array(8192);
      while (!received.includes("\r\n\r\n")) {
        const n = await conn.read(buf);
        if (n === null) return;
        received += decoder.decode(buf.subarray(0, n));
      }
      await conn.write(
        encoder.encode("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc"),
      );
      // Wrapper closes the connection here, 7 bytes short.
    },
    async (port) => {
      await assertRejects(
        () => fetchPinned(`http://partial.invalid:${port}/`, "127.0.0.1", { timeout: 5_000 }),
        Error,
        "Connection closed before body complete",
      );
    },
  );
});

// ===========================================================================
// S. Security pins — threat model t_b85bd278 (F1–F9)
// CURRENT = live pin of today's behaviour. DESIRED = `ignore: true`
// companion asserting the fixed behaviour.
// ===========================================================================

// --- F1: trailing-dot blocked hostnames -------------------------------------

Deno.test("S/F1 CURRENT: trailing-dot blocked hostnames are accepted by validateUrl", () => {
  // isBlockedHostname / the localhost list compare without stripping a
  // trailing dot, and WHATWG keeps it for DNS names.
  for (
    const host of [
      "localhost.",
      "metadata.google.internal.",
      "metadata.goog.",
      "host.docker.internal.",
      "kubernetes.default.svc.",
    ]
  ) {
    expectValid(validateUrl(`https://${host}/`), host);
  }
  // Controls: IP literals lose the dot in canonicalization and stay blocked.
  expectInvalid(validateUrl("https://127.0.0.1./"), "Localhost not allowed");
  expectInvalid(validateUrl("https://169.254.169.254./"), "Hostname is blocked");
  // A legitimate trailing-dot public host is accepted — the fix must
  // normalize, not reject dotted-root names outright.
  expectValid(validateUrl("https://example.com./"), "example.com.");
});

Deno.test({
  name: "S/F1 DESIRED: trailing-dot blocked hostnames are rejected",
  ignore: true, // F1: accepted today; un-ignore when hostname normalization lands
  fn: () => {
    for (
      const host of [
        "localhost.",
        "metadata.google.internal.",
        "metadata.goog.",
        "host.docker.internal.",
        "kubernetes.default.svc.",
      ]
    ) {
      expectInvalid(validateUrl(`https://${host}/`));
    }
    expectValid(validateUrl("https://example.com./"));
  },
});

Deno.test("S/F1 CURRENT: isSafeToFetch treats a trailing-dot metadata host as safe", () => {
  // Sync-only consumers see no DNS check at all.
  assertEquals(isSafeToFetch("https://example.com./x"), {
    safe: true,
    sanitizedUrl: "https://example.com./x",
  });
  assertEquals(
    isSafeToFetch("https://metadata.google.internal./x").safe,
    true,
  );
});

// --- F2: IPv6 embedding forms -------------------------------------------------

Deno.test("S/F2 CURRENT: IPv6 embedding forms of private IPv4 are classified public", async () => {
  for (
    const url of [
      "https://[::ffff:0:7f00:1]/", // ::ffff:0:0/96 — embeds 127.0.0.1
      "https://[::ffff:0:a9fe:a9fe]/", // ::ffff:0:0/96 — embeds 169.254.169.254
      "https://[2002:7f00:1::]/", // 6to4 — embeds 127.0.0.1
      "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", // Teredo — embeds 169.254.169.254
    ]
  ) {
    expectValid(validateUrl(url));
    const r = await resolveAndValidateUrl(url);
    assertEquals(r.valid, true, `${url} should be (wrongly) valid today`);
    assert(Array.isArray(r.resolvedIps) && r.resolvedIps.length > 0);
  }
});

Deno.test({
  name: "S/F2 DESIRED: IPv6 embedding forms of private IPv4 are rejected",
  ignore: true, // F2: classified public today; un-ignore on structural IPv6 parsing
  fn: async () => {
    for (
      const url of [
        "https://[::ffff:0:7f00:1]/",
        "https://[::ffff:0:a9fe:a9fe]/",
        "https://[2002:7f00:1::]/",
        "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/",
      ]
    ) {
      expectInvalid(validateUrl(url));
      expectInvalid(await resolveAndValidateUrl(url));
    }
    expectValid(validateUrl("https://[::ffff:8.8.8.8]/"));
    expectValid(validateUrl("https://[2001:4860:4860::8888]/"));
  },
});

Deno.test("S/F2: non-embedding IPv4-mapped / NAT64 forms are rejected today", () => {
  expectInvalid(validateUrl("https://[::ffff:7f00:1]/"), "Hostname is blocked");
  expectInvalid(validateUrl("https://[64:ff9b::a9fe:a9fe]/"), "Hostname is blocked");
});

// --- F3: 198.18.0.0/15 benchmarking range --------------------------------------

Deno.test("S/F3 CURRENT: a DNS answer in 198.18.0.0/15 is accepted", async () => {
  const restore = stubDns({ A: ["198.18.0.1"] });
  try {
    const r = await resolveAndValidateUrl("https://host.example/");
    assertEquals(r.valid, true, `198.18.0.1 accepted today: ${JSON.stringify(r)}`);
    assertEquals(r.resolvedIps, ["198.18.0.1"]);
  } finally {
    restore();
  }
  // Neighbours outside the /15 pass today and must keep passing.
  for (const ip of ["198.17.255.255", "198.20.0.1"]) {
    const r2 = stubDns({ A: [ip] });
    try {
      assertEquals((await resolveAndValidateUrl("https://host.example/")).valid, true);
    } finally {
      r2();
    }
  }
});

Deno.test({
  name: "S/F3 DESIRED: a DNS answer in 198.18.0.0/15 is rejected",
  ignore: true, // F3: range absent from PRIVATE_IP_RANGES today
  fn: async () => {
    const restore = stubDns({ A: ["198.18.0.1"] });
    try {
      expectInvalid(
        await resolveAndValidateUrl("https://host.example/"),
        "is private/internal",
      );
    } finally {
      restore();
    }
  },
});

// --- F4: fetchPinned argument validation ---------------------------------------

Deno.test("S/F4 CURRENT: fetchPinned fetches a non-http(s) scheme as plain HTTP", async () => {
  await withLocalServer(
    () => new Response("FTP-AS-HTTP", { status: 200 }),
    async (port) => {
      const resp = await fetchPinned(
        `ftp://ftp.invalid:${port}/`,
        "127.0.0.1",
        { timeout: 5_000 },
      );
      assertEquals(resp.status, 200);
      assertEquals(await resp.text(), "FTP-AS-HTTP");
    },
  );
});

Deno.test({
  name: "S/F4 DESIRED: fetchPinned rejects non-http(s) schemes",
  ignore: true, // F4: ftp:// is fetched as HTTP today
  fn: async () => {
    await withLocalServer(
      () => new Response("should-not-arrive", { status: 200 }),
      async (port) => {
        await assertRejects(
          () => fetchPinned(`ftp://ftp.invalid:${port}/`, "127.0.0.1", { timeout: 5_000 }),
          Error,
        );
      },
    );
  },
});

Deno.test("S/F4 CURRENT: fetchPinned forwards a CRLF header value as a new header", async () => {
  let injected: string | null = null;
  await withLocalServer(
    (req) => {
      injected = req.headers.get("x-injected");
      return new Response("ok", { status: 200 });
    },
    async (port) => {
      const resp = await fetchPinned(
        `http://crlf.invalid:${port}/`,
        "127.0.0.1",
        { timeout: 5_000, headers: { "X-Test": "a\r\nX-Injected: pwned" } },
      );
      assertEquals(resp.status, 200);
      assertEquals(injected, "pwned");
    },
  );
});

Deno.test({
  name: "S/F4 DESIRED: fetchPinned rejects CR/LF in header names and values",
  ignore: true, // F4: header injection succeeds today
  fn: async () => {
    await withLocalServer(
      () => new Response("should-not-arrive", { status: 200 }),
      async (port) => {
        await assertRejects(
          () =>
            fetchPinned(`http://crlf.invalid:${port}/`, "127.0.0.1", {
              timeout: 5_000,
              headers: { "X-Test": "a\r\nX-Injected: pwned" },
            }),
          Error,
        );
      },
    );
  },
});

Deno.test("S/F4 CURRENT: fetchPinned drops credentials instead of sending them", async () => {
  let authorization: string | null = "unset";
  await withLocalServer(
    (req) => {
      authorization = req.headers.get("authorization");
      return new Response("ok", { status: 200 });
    },
    async (port) => {
      const resp = await fetchPinned(
        `http://user:secret@cred.invalid:${port}/`,
        "127.0.0.1",
        { timeout: 5_000 },
      );
      assertEquals(resp.status, 200);
      assertEquals(authorization, null);
    },
  );
});

// --- F5: allowLocalhost is inert ----------------------------------------------

Deno.test("S/F5 CURRENT: allowLocalhost:true does not allow any localhost form", () => {
  // The flag only skips the first check; BLOCKED_HOSTNAMES / the private-IP
  // check reject every form anyway. Pin the fail-closed outcome and flag
  // the dead option for removal or threading.
  for (
    const url of [
      "https://localhost/",
      "https://127.0.0.1/",
      "https://0.0.0.0/",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
    ]
  ) {
    expectInvalid(validateUrl(url, { allowLocalhost: true }));
  }
});

// --- F6: every dotted-quad literal is rejected ----------------------------------

Deno.test("S/F6 CURRENT: validateUrl rejects every dotted-quad IPv4 literal", () => {
  // The numeric-rebinding regex is unanchored at the end, so any
  // `a.b.c.d…` host matches — public addresses included.
  for (
    const host of [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "172.32.0.1",
      "100.128.0.1",
      "1.2.3.4.example.com",
    ]
  ) {
    expectInvalid(validateUrl(`https://${host}/`), "Hostname is blocked");
  }
});

Deno.test("S/F6 CURRENT: resolveAndValidateUrl rejects a public dotted quad at the gate", async () => {
  // Consequently the IP-literal branch of resolveAndValidateUrl is
  // unreachable for dotted IPv4; the gate reason, not a DNS/IP check,
  // is what a caller sees.
  const r = await resolveAndValidateUrl("https://8.8.8.8/");
  expectInvalid(r, "Hostname is blocked");
  assertEquals(r.resolvedIps, undefined);
});

Deno.test({
  name: "S/F6 DESIRED: resolveAndValidateUrl resolves a public dotted-quad literal",
  ignore: true, // F6: numeric-regex overreach rejects all IPv4 literals today
  fn: async () => {
    const r = await resolveAndValidateUrl("https://8.8.8.8/");
    assertEquals(r.valid, true);
    assertEquals(r.resolvedIps, ["8.8.8.8"]);
  },
});

// --- F7: non-string input --------------------------------------------------------

Deno.test("S/F7 CURRENT: validateUrl throws TypeError on null/undefined, coerces other types", () => {
  assertThrows(
    () => validateUrl(null as unknown as string),
    TypeError,
    "length",
  );
  assertThrows(
    () => validateUrl(undefined as unknown as string),
    TypeError,
    "length",
  );
  expectInvalid(validateUrl(42 as unknown as string), "Invalid URL format");
});

Deno.test({
  name: "S/F7 DESIRED: validateUrl returns invalid instead of throwing on non-strings",
  ignore: true, // F7: null/undefined throw today
  fn: () => {
    expectInvalid(validateUrl(null as unknown as string));
    expectInvalid(validateUrl(undefined as unknown as string));
    expectInvalid(validateUrl(42 as unknown as string));
  },
});

// --- F8: sanitize / isSafeToFetch are not safety checks -------------------------

Deno.test("S/F8: isSafeToFetch does no DNS and trusts the sync layer only", () => {
  // A public-looking hostname is "safe" here even though the gated path
  // might later resolve it privately; only resolveAndValidateUrl +
  // fetchPinned are the SSRF gate. The trailing-dot case in S/F1 is the
  // same hole seen through isSafeToFetch.
  assertEquals(isSafeToFetch("https://example.com/x").safe, true);
});

// --- F9: port denylist only ------------------------------------------------------

Deno.test("S/F9: only the nine listed ports are rejected; others are accepted", () => {
  for (const port of [22, 23, 25, 110, 143, 3306, 5432, 6379, 27017]) {
    expectInvalid(
      validateUrl(`https://example.com:${port}/`),
      `Port ${port} is not allowed`,
    );
  }
  // Pinned denylist-only behaviour: Docker, memcached, FTP and port 0
  // all pass the sync layer (the gated path's IP check dominates there).
  for (const port of [0, 21, 2375, 8080, 8443, 11211]) {
    expectValid(validateUrl(`https://example.com:${port}/`));
  }
});
