/**
 * Console Theme Tests
 * Unit tests for lib/logger/console-theme.ts — themed output formatting:
 * banner, section headers, environment info (level mapping across
 * NODE_ENV), key-value pairs, status boxes, progress bar math, and
 * timeline event status mapping.
 *
 * The repo test harness preloads happy-dom (bunfig.toml), so `window` exists
 * and the statically-imported module takes the BROWSER branch (%c + CSS
 * styling). The SERVER branch (ANSI output) is covered separately by deleting
 * `window` and cache-bust importing a fresh module instance (IS_BROWSER is
 * resolved at module load).
 */

import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { ANSI, COLORS } from "../styles";
import {
  printBanner,
  printEnvInfo,
  printErrorBox,
  printKeyValue,
  printProgress,
  printSection,
  printSuccessBox,
  printTimelineEvent,
  printWarningBox,
  theme,
} from "../console-theme";

type ThemeModule = typeof import("../console-theme");

// bun/@types mark NODE_ENV readonly; the repo-wide workaround (see
// rateLimit.test.ts, vault.test.ts) is a Record cast.
const env = process.env as Record<string, string | undefined>;

function captureLog(fn: () => void): string[][] {
  const spy = spyOn(console, "info").mockImplementation(() => {});
  try {
    fn();
    return spy.mock.calls.map((call: unknown[]) => call.map((a: unknown) => String(a)));
  } finally {
    spy.mockRestore();
  }
}

function joined(args: string[]): string {
  return args.join(" ");
}

async function importServerBranch<T>(modulePath: string): Promise<T> {
  const w = (globalThis as { window?: unknown }).window;
  delete (globalThis as { window?: unknown }).window;
  try {
    // Non-literal specifier: fresh module instance with IS_BROWSER=false.
    return (await import(`${modulePath}?server-branch=${Date.now()}`)) as T;
  } finally {
    (globalThis as { window?: unknown }).window = w;
  }
}

describe("Console Theme (browser branch)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    env.NODE_ENV = originalNodeEnv;
  });

  describe("printBanner", () => {
    it("prints the ASCII banner and tagline with %c styling", () => {
      const lines = captureLog(printBanner);
      expect(lines).toHaveLength(3); // banner, tagline, blank line
      expect(joined(lines[0])).toContain("█"); // block-character art
      expect(joined(lines[0])).toContain(COLORS.primary);
      expect(joined(lines[1])).toContain("Reducing food waste, one share at a time");
      expect(joined(lines[1])).toContain(COLORS.muted);
    });
  });

  describe("printSection", () => {
    it("prints a header with the default icon and a 50-char rule", () => {
      const lines = captureLog(() => printSection("Data Layer"));
      expect(lines).toHaveLength(1);
      const out = joined(lines[0]);
      expect(out).toContain("📦");
      expect(out).toContain("Data Layer");
      expect(out).toContain("═".repeat(50));
      expect(out).toContain(COLORS.primary);
    });

    it("honors a custom icon", () => {
      const lines = captureLog(() => printSection("Auth", "🔐"));
      const out = joined(lines[0]);
      expect(out).toContain("🔐");
      expect(out).toContain("Auth");
      expect(out).not.toContain("📦");
    });
  });

  describe("printEnvInfo (level mapping)", () => {
    it("maps a non-production NODE_ENV to the warn background", () => {
      env.NODE_ENV = "test";
      const lines = captureLog(printEnvInfo);
      expect(lines).toHaveLength(1);
      const out = joined(lines[0]);
      expect(out).toContain("TEST");
      expect(out).toContain(`background: ${COLORS.warn}`);
      expect(out).not.toContain(`background: ${COLORS.success}`);
    });

    it("maps NODE_ENV=production to the success background", () => {
      env.NODE_ENV = "production";
      const lines = captureLog(printEnvInfo);
      const out = joined(lines[0]);
      expect(out).toContain("PRODUCTION");
      expect(out).toContain(`background: ${COLORS.success}`);
    });

    it("falls back to DEVELOPMENT when NODE_ENV is unset", () => {
      delete env.NODE_ENV;
      const lines = captureLog(printEnvInfo);
      const out = joined(lines[0]);
      expect(out).toContain("DEVELOPMENT");
      expect(out).toContain(`background: ${COLORS.warn}`);
    });
  });

  describe("printKeyValue", () => {
    it("prints key: value with muted/cyan styling and no icon by default", () => {
      const lines = captureLog(() => printKeyValue("endpoint", "/api/health"));
      expect(lines).toHaveLength(1);
      const out = joined(lines[0]);
      expect(out).toContain("endpoint: ");
      expect(out).toContain("/api/health");
      expect(out).toContain(COLORS.muted);
      expect(out).toContain(COLORS.cyan);
    });

    it("prefixes the given icon", () => {
      const lines = captureLog(() => printKeyValue("retries", 3, "🔁"));
      const out = joined(lines[0]);
      expect(out).toContain("🔁 ");
      expect(out).toContain("retries: ");
      expect(out).toContain("3");
    });

    it("renders boolean values", () => {
      const lines = captureLog(() => printKeyValue("flag", true));
      expect(joined(lines[0])).toContain("true");
    });
  });

  describe("status boxes", () => {
    it("printSuccessBox uses the success background and check mark", () => {
      const lines = captureLog(() => printSuccessBox("done"));
      const out = joined(lines[0]);
      expect(out).toContain("✅");
      expect(out).toContain("done");
      expect(out).toContain(`background: ${COLORS.success}`);
    });

    it("printErrorBox uses the error background and cross mark", () => {
      const lines = captureLog(() => printErrorBox("failed"));
      const out = joined(lines[0]);
      expect(out).toContain("❌");
      expect(out).toContain("failed");
      expect(out).toContain(`background: ${COLORS.error}`);
    });

    it("printWarningBox uses the warn background and warning mark", () => {
      const lines = captureLog(() => printWarningBox("careful"));
      const out = joined(lines[0]);
      expect(out).toContain("⚠️");
      expect(out).toContain("careful");
      expect(out).toContain(`background: ${COLORS.warn}`);
    });
  });

  describe("printProgress (bar math)", () => {
    it("renders a half-filled bar at 50%", () => {
      const lines = captureLog(() => printProgress(50, 100));
      const out = joined(lines[0]);
      expect(out).toContain("50%");
      expect(out).toContain("█".repeat(10));
      expect(out).toContain("░".repeat(10));
    });

    it("renders an empty bar at 0% and a full bar at 100%", () => {
      expect(joined(captureLog(() => printProgress(0, 100))[0])).toContain("░".repeat(20));
      const full = joined(captureLog(() => printProgress(100, 100))[0]);
      expect(full).toContain("█".repeat(20));
      expect(full).toContain("100%");
    });

    it("prefixes the label when given", () => {
      const lines = captureLog(() => printProgress(25, 100, "upload"));
      const out = joined(lines[0]);
      expect(out).toContain("upload: ");
      expect(out).toContain("25%");
      // 25% -> filled = round(25/5) = 5
      expect(out).toContain("█".repeat(5));
      expect(out).toContain("░".repeat(15));
    });

    it("rounds the percentage to whole numbers", () => {
      const lines = captureLog(() => printProgress(1, 3));
      expect(joined(lines[0])).toContain("33%");
    });
  });

  describe("printTimelineEvent (status mapping)", () => {
    it("maps success to a filled dot and the success color", () => {
      const lines = captureLog(() => printTimelineEvent("12:00", "booted", "success"));
      const out = joined(lines[0]);
      expect(out).toContain("12:00");
      expect(out).toContain("booted");
      expect(out).toContain("●");
      expect(out).toContain(COLORS.success);
    });

    it("maps error to a filled dot and the error color", () => {
      const lines = captureLog(() => printTimelineEvent("12:01", "crashed", "error"));
      const out = joined(lines[0]);
      expect(out).toContain("●");
      expect(out).toContain(COLORS.error);
    });

    it("maps pending to an open dot and the muted color", () => {
      const lines = captureLog(() => printTimelineEvent("12:02", "waiting", "pending"));
      const out = joined(lines[0]);
      expect(out).toContain("○");
      expect(out).toContain(COLORS.muted);
    });

    it("defaults to the success status", () => {
      const lines = captureLog(() => printTimelineEvent("12:03", "implicit"));
      const out = joined(lines[0]);
      expect(out).toContain("●");
      expect(out).toContain(COLORS.success);
    });
  });

  describe("theme facade", () => {
    it("exposes every print function under short names", () => {
      expect(typeof theme.banner).toBe("function");
      expect(typeof theme.section).toBe("function");
      expect(typeof theme.envInfo).toBe("function");
      expect(typeof theme.keyValue).toBe("function");
      expect(typeof theme.successBox).toBe("function");
      expect(typeof theme.errorBox).toBe("function");
      expect(typeof theme.warningBox).toBe("function");
      expect(typeof theme.progress).toBe("function");
      expect(typeof theme.timeline).toBe("function");
      expect(theme.banner).toBe(printBanner);
      expect(theme.progress).toBe(printProgress);
    });
  });
});

describe("Console Theme (server branch)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  let mod: ThemeModule;

  afterEach(() => {
    env.NODE_ENV = originalNodeEnv;
  });

  it("printBanner uses ANSI magenta and the tagline", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");
    const lines = captureLog(mod.printBanner);
    expect(lines).toHaveLength(2);
    const out = joined(lines[0]);
    expect(out.startsWith(ANSI.magenta)).toBe(true);
    expect(out).toContain("█");
    expect(joined(lines[1])).toContain("Reducing food waste, one share at a time");
  });

  it("printSection uses ANSI bold + magenta header and gray rule", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");
    const lines = captureLog(() => mod.printSection("Data Layer"));
    expect(lines).toHaveLength(2);
    expect(joined(lines[0])).toContain("📦");
    expect(joined(lines[0])).toContain("Data Layer");
    expect(joined(lines[0])).toContain(ANSI.bold);
    expect(joined(lines[1])).toContain("═".repeat(50));
  });

  it("printEnvInfo maps production to ANSI green, others to yellow", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");

    env.NODE_ENV = "production";
    let out = joined(captureLog(mod.printEnvInfo)[0]);
    expect(out).toContain("PRODUCTION");
    expect(out).toContain(ANSI.green);

    env.NODE_ENV = "test";
    out = joined(captureLog(mod.printEnvInfo)[0]);
    expect(out).toContain("TEST");
    expect(out).toContain(ANSI.yellow);
  });

  it("status boxes use ANSI background colors", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");

    let out = joined(captureLog(() => mod.printSuccessBox("done"))[0]);
    expect(out).toContain(ANSI.bgGreen);
    expect(out).toContain("✅");

    out = joined(captureLog(() => mod.printErrorBox("failed"))[0]);
    expect(out).toContain(ANSI.bgRed);
    expect(out).toContain("❌");

    out = joined(captureLog(() => mod.printWarningBox("careful"))[0]);
    expect(out).toContain(ANSI.bgYellow);
    expect(out).toContain("⚠️");
  });

  it("printProgress renders the same bar math without CSS", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");
    const out = joined(captureLog(() => mod.printProgress(50, 100, "load"))[0]);
    expect(out).toContain("load: ");
    expect(out).toContain("█".repeat(10));
    expect(out).toContain("░".repeat(10));
    expect(out).toContain("50%");
    expect(out).toContain(ANSI.magenta);
  });

  it("printTimelineEvent maps statuses to ANSI colors", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");

    let out = joined(captureLog(() => mod.printTimelineEvent("12:00", "booted", "success"))[0]);
    expect(out).toContain("●");
    expect(out).toContain(ANSI.green);

    out = joined(captureLog(() => mod.printTimelineEvent("12:01", "crashed", "error"))[0]);
    expect(out).toContain(ANSI.red);

    out = joined(captureLog(() => mod.printTimelineEvent("12:02", "waiting", "pending"))[0]);
    expect(out).toContain("○");
    expect(out).toContain(ANSI.gray);
  });

  it("theme facade re-exports the server-branch functions", async () => {
    mod = await importServerBranch<ThemeModule>("../console-theme");
    expect(mod.theme.banner).toBe(mod.printBanner);
    expect(mod.theme.timeline).toBe(mod.printTimelineEvent);
  });
});
