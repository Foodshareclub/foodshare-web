import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../../scripts/supply-chain-provenance.ts");

function runProvenance(cwd: string, args: string[], env: Record<string, string>) {
  return Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("supply-chain-provenance", () => {
  test("writes valid SLSA-lite provenance with lockfile sha256 and vulnerability count", () => {
    const dir = mkdtempSync(join(tmpdir(), "fs-prov-"));
    try {
      const lockContent = '{"lockfileVersion": 1}\n';
      writeFileSync(join(dir, "bun.lock"), lockContent);
      writeFileSync(
        join(dir, "osv-report.json"),
        JSON.stringify({
          results: [
            {
              packages: [{ vulnerabilities: [{ id: "GHSA-1" }, { id: "GHSA-2" }] }],
            },
          ],
        }),
      );

      const expectedSha = `sha256:${new Bun.CryptoHasher("sha256").update(lockContent).digest("hex")}`;
      const res = runProvenance(dir, ["bun.lock"], {
        GITHUB_REPOSITORY: "Foodshareclub/foodshare-web",
        GITHUB_SHA: "deadbeef1234",
        OSV_SCANNER_VERSION: "2.7.1",
        OSV_SHA: "abc123",
      });

      expect(res.exitCode).toBe(0);
      const record = JSON.parse(readFileSync(join(dir, "provenance.json"), "utf8"));
      expect(record.schema).toBe("slsa-lite/v1");
      expect(record.repo).toBe("foodshare-web");
      expect(record.commit).toBe("deadbeef1234");
      expect(record.resolvedDependencies.lockfiles["bun.lock"]).toBe(expectedSha);
      expect(record.toolchain["osv-scanner"]).toBe("2.7.1");
      expect(record.toolchain["osv-scanner-sha256"]).toBe("abc123");
      expect(record.scan["vulnerabilities-reported"]).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fails closed when required env vars or lockfiles are missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "fs-prov-fail-"));
    try {
      const noArgs = runProvenance(dir, [], {
        GITHUB_REPOSITORY: "Foodshareclub/foodshare-web",
        GITHUB_SHA: "deadbeef",
        OSV_SCANNER_VERSION: "2.7.1",
        OSV_SHA: "abc",
      });
      expect(noArgs.exitCode).toBe(1);

      const noEnv = runProvenance(dir, ["bun.lock"], {
        GITHUB_REPOSITORY: "",
        GITHUB_SHA: "deadbeef",
        OSV_SCANNER_VERSION: "2.7.1",
        OSV_SHA: "abc",
      });
      expect(noEnv.exitCode).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
