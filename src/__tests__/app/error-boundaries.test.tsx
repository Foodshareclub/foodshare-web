import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import AdminAnalyticsError from "@/app/admin/analytics/error";
import MessagesError from "@/app/messages/error";

/**
 * Every page segment needs its own error boundary.
 *
 * A boundary in a parent segment does catch a child error, but only with
 * the parent's copy: settings/* fell back to the root boundary, and the
 * admin/email children each hand-rolled their own. The rule is now
 * per-segment: a `page.tsx` without a sibling `error.tsx` is a route
 * whose failures render whatever boundary happens to sit above it.
 * This test walks the tree so a new route without a boundary fails here
 * instead of shipping uncovered.
 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === "page.tsx") out.push(full);
  }
  return out;
}

describe("error boundary coverage", () => {
  const appRoot = join(import.meta.dir, "..", "..", "..", "src", "app");
  const pages = walk(appRoot);

  it("finds the route tree", () => {
    expect(pages.length).toBeGreaterThan(50);
  });

  it("has an error.tsx beside every page.tsx", () => {
    const missing = pages.filter((page) => !existsSync(join(page, "..", "error.tsx")));
    expect(missing).toEqual([]);
  });

  it("keeps every boundary a client component wired to reset()", () => {
    const boundaries = pages.map((page) => join(page, "..", "error.tsx"));
    for (const boundary of boundaries) {
      const source = readFileSync(boundary, "utf8");
      expect(source.startsWith('"use client"')).toBe(true);
      expect(source).toContain("reset");
    }
  });
});

/**
 * Spot-check the shared pattern on one default and one admin boundary:
 * a fallback that shows the way out, and no error message or stack
 * trace reaching the visitor in any environment.
 */
describe("route error boundaries do not leak error details", () => {
  const secret = new Error("SECRET_INTERNAL_DETAIL_12345");
  secret.stack = "Error: SECRET_INTERNAL_DETAIL_12345\n    at secretFrame (/srv/app/secret.ts:1:1)";

  it("messages boundary: friendly fallback, no message or stack", () => {
    const { container } = render(<MessagesError error={secret} reset={() => {}} />);

    expect(screen.getByRole("heading", { name: /something went wrong/i })).toBeDefined();
    expect(screen.getByRole("button", { name: /try again/i })).toBeDefined();
    expect(container.textContent).not.toContain("SECRET_INTERNAL_DETAIL_12345");
    expect(container.textContent).not.toContain("secretFrame");
    expect(container.textContent).not.toContain("Stack Trace");
  });

  it("admin boundary: friendly fallback, no message or stack", () => {
    const { container } = render(<AdminAnalyticsError error={secret} reset={() => {}} />);

    expect(screen.getByRole("heading", { name: /admin panel error/i })).toBeDefined();
    expect(screen.getByRole("button", { name: /retry operation/i })).toBeDefined();
    expect(container.textContent).not.toContain("SECRET_INTERNAL_DETAIL_12345");
    expect(container.textContent).not.toContain("secretFrame");
    expect(container.textContent).not.toContain("Stack Trace");
  });
});
