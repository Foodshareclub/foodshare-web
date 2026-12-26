import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");

describe("workflow contract", () => {
  test("every validate matrix job in web.yml maps to a real package.json script", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const workflow = Bun.YAML.parse(readFileSync(resolve(ROOT, ".github/workflows/web.yml"), "utf8")) as {
      jobs: { validate?: { strategy?: { matrix?: { job?: string[] } } } };
    };
    const jobs = workflow.jobs.validate?.strategy?.matrix?.job ?? [];
    expect(jobs.length).toBeGreaterThan(0);

    for (const job of jobs) {
      expect(pkg.scripts[job]).toBeDefined();
    }
  });

  test("web.yml keeps build-output artifact retention bounded to 1 day", () => {
    const workflow = Bun.YAML.parse(readFileSync(resolve(ROOT, ".github/workflows/web.yml"), "utf8")) as {
      jobs: {
        build?: {
          steps?: Array<{ name?: string; with?: { "retention-days"?: number } }>;
        };
      };
    };
    const upload = workflow.jobs.build?.steps?.find((s) => s.name === "Upload Build Artifact");
    expect(upload?.with?.["retention-days"]).toBe(1);
  });

  test("web.yml deploy job verifies live /api/ready revision after SSH deploy", () => {
    const workflow = Bun.YAML.parse(readFileSync(resolve(ROOT, ".github/workflows/web.yml"), "utf8")) as {
      jobs: {
        deploy?: {
          steps?: Array<{ name?: string; env?: Record<string, string>; run?: string }>;
        };
      };
    };
    const verify = workflow.jobs.deploy?.steps?.find((s) => s.name === "Verify live revision");
    expect(verify).toBeDefined();
    expect(verify?.run).toContain("/api/ready");
    expect(verify?.run).toContain("body?.data?.revision");
    expect(verify?.env?.DEPLOY_SHA).toBe("${{ github.sha }}");
  });
});
