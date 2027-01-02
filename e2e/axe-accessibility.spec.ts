import { expect, test } from "@playwright/test";

/**
 * axe-core automated accessibility checks for the main public user routes.
 *
 * Prior state: no e2e spec ran axe-core at all — `e2e/accessibility.spec.ts`
 * asserted heuristics (titles, alt attributes, focusability) and the only
 * axe integration was the dev-only `AccessibilityChecker` overlay. This
 * spec injects the repo-pinned axe-core (package.json devDependency) into
 * the live page and asserts zero violations for WCAG 2.1 A/AA + best
 * practice rules.
 *
 * Covered: every main route reachable without credentials — feed/home,
 * listings, forum, volunteer, organisations, auth entry points, contact,
 * donation, and static help/legal pages.
 *
 * Not covered (recorded, not silently skipped): the authenticated routes
 * /profile, /settings, /chat, /messages, /my-posts and /new redirect to
 * /auth/login when unauthenticated, and the e2e suite has no credentials.
 * The boundary test below pins that redirect behaviour and axe-checks the
 * login page they land on. Dynamic detail routes (/food/[id], /forum/[id])
 * need seeded data the e2e environment does not provide.
 */

const AXE_RULE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"];

type AxeNode = {
  html: string;
  target: unknown[];
  failureSummary?: string;
};

type AxeViolation = {
  id: string;
  impact: string | null;
  description: string;
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
};

const PUBLIC_ROUTES: Array<{ path: string; name: string }> = [
  { path: "/", name: "feed / home" },
  { path: "/food", name: "food listings" },
  { path: "/thing", name: "thing listings" },
  { path: "/forum", name: "forum" },
  { path: "/volunteer", name: "volunteer" },
  { path: "/organisation", name: "organisations" },
  { path: "/auth/login", name: "login" },
  { path: "/auth/forgot-password", name: "forgot password" },
  { path: "/contact", name: "contact" },
  { path: "/donation", name: "donation" },
  { path: "/terms", name: "terms" },
  { path: "/privacy", name: "privacy" },
  { path: "/help", name: "help" },
];

const AUTH_GATED_ROUTES = ["/profile", "/settings", "/chat", "/messages", "/my-posts", "/new"];

async function runAxe(page: import("@playwright/test").Page): Promise<AxeViolation[]> {
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  const violations = await page.evaluate(async (tags) => {
    const axe = (window as unknown as { axe: { run: Function } }).axe;
    const results = await axe.run(document, {
      runOnly: { type: "tag", values: tags },
      resultTypes: ["violations"],
    });
    return results.violations as AxeViolation[];
  }, AXE_RULE_TAGS);
  return violations;
}

function formatViolations(route: string, violations: AxeViolation[]): string {
  const lines = violations.map((v) => {
    const nodes = v.nodes
      .map((n) => `    - ${JSON.stringify(n.target)} ${n.html}\n      ${n.failureSummary ?? ""}`)
      .join("\n");
    return `[${v.impact ?? "unknown"}] ${v.id}: ${v.help}\n  ${v.description}\n  ${v.helpUrl}\n${nodes}`;
  });
  return `axe violations on ${route} (${violations.length}):\n${lines.join("\n")}`;
}

test.describe("axe-core: public main routes", () => {
  test.use({ viewport: { width: 1366, height: 900 } });

  for (const { path, name } of PUBLIC_ROUTES) {
    test(`${name} (${path}) has no axe violations`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");
      // Let client components hydrate and mount (footer locale switcher,
      // nav, feed cards) before scanning — a scan of a half-mounted page
      // measures the loading state, not the route.
      await page.waitForTimeout(2500);

      const violations = await runAxe(page);
      expect(violations, formatViolations(path, violations)).toEqual([]);
    });
  }
});

test.describe("axe-core: authenticated-route boundary", () => {
  test.use({ viewport: { width: 1366, height: 900 } });

  test("auth-gated routes redirect to login, which itself passes axe", async ({ page }) => {
    for (const path of AUTH_GATED_ROUTES) {
      await page.goto(path);
      // Gated pages redirect client-side after the auth session resolves,
      // so wait for the navigation rather than sampling at domcontentloaded.
      await page.waitForURL(/\/auth\/login/, { timeout: 15000 });
      expect(page.url(), `${path} should redirect to /auth/login`).toContain("/auth/login");
    }

    await page.waitForTimeout(2500);
    const violations = await runAxe(page);
    expect(violations, formatViolations("/auth/login (via gated redirect)", violations)).toEqual([]);
  });
});
