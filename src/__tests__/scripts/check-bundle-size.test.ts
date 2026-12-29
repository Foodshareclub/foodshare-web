import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../../scripts/check-bundle-size.ts");

function runWithFixture(setup: (root: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "fs-bundle-check-"));
  try {
    setup(dir);
    return Bun.spawnSync(["bun", SCRIPT], {
      env: {
        PATH: process.env.PATH ?? "",
        BUNDLE_CHECK_ROOT: dir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("check-bundle-size fail-closed guards", () => {
  test("fails when route-bundle-stats.json is missing", () => {
    const res = runWithFixture(() => {});
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("No route bundle stats");
  });

  test("fails closed when a chunk referenced by route-bundle-stats.json is missing", () => {
    const res = runWithFixture((root) => {
      mkdirSync(join(root, ".next", "diagnostics"), { recursive: true });
      mkdirSync(join(root, ".next", "static", "chunks"), { recursive: true });
      mkdirSync(join(root, ".next", "server", "app"), { recursive: true });
      writeFileSync(
        join(root, ".next", "diagnostics", "route-bundle-stats.json"),
        JSON.stringify([
          {
            route: "/",
            firstLoadUncompressedJsBytes: 1024,
            firstLoadChunkPaths: [".next/static/chunks/missing.js"],
          },
        ]),
      );
    });
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("missing.js");
  });

  test("fails closed when no prerendered HTML pages exist", () => {
    const res = runWithFixture((root) => {
      mkdirSync(join(root, ".next", "diagnostics"), { recursive: true });
      mkdirSync(join(root, ".next", "static", "chunks"), { recursive: true });
      mkdirSync(join(root, ".next", "server", "app"), { recursive: true });
      writeFileSync(join(root, ".next", "static", "chunks", "app.js"), "console.log('ok');");
      writeFileSync(
        join(root, ".next", "diagnostics", "route-bundle-stats.json"),
        JSON.stringify([
          {
            route: "/",
            firstLoadUncompressedJsBytes: 100,
            firstLoadChunkPaths: [".next/static/chunks/app.js"],
          },
        ]),
      );
    });
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("no prerendered HTML pages");
  });

  test("fails closed when prerendered HTML pages share no global CSS", () => {
    const res = runWithFixture((root) => {
      mkdirSync(join(root, ".next", "diagnostics"), { recursive: true });
      mkdirSync(join(root, ".next", "static", "chunks"), { recursive: true });
      mkdirSync(join(root, ".next", "server", "app"), { recursive: true });
      writeFileSync(join(root, ".next", "static", "chunks", "app.js"), "console.log('ok');");
      writeFileSync(
        join(root, ".next", "server", "app", "index.html"),
        '<html><head><link rel="stylesheet" href="/_next/static/chunks/a.css"></head></html>',
      );
      writeFileSync(
        join(root, ".next", "server", "app", "about.html"),
        '<html><head><link rel="stylesheet" href="/_next/static/chunks/b.css"></head></html>',
      );
      writeFileSync(
        join(root, ".next", "diagnostics", "route-bundle-stats.json"),
        JSON.stringify([
          {
            route: "/",
            firstLoadUncompressedJsBytes: 100,
            firstLoadChunkPaths: [".next/static/chunks/app.js"],
          },
        ]),
      );
    });
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("no shared global CSS files");
  });
});
