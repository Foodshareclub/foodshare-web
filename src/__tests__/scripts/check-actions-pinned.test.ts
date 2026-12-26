import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../../scripts/check-actions-pinned.ts");

function runGate(workflowYaml: string) {
  const dir = mkdtempSync(join(tmpdir(), "fs-actions-gate-"));
  try {
    const wfDir = join(dir, ".github", "workflows");
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(join(wfDir, "ci.yml"), workflowYaml);
    return Bun.spawnSync(["bun", SCRIPT, dir], {
      stdout: "pipe",
      stderr: "pipe",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VALID_WORKFLOW = `name: CI
on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: false

env:
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: "true"

jobs:
  check:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          persist-credentials: false
      - name: Run check
        env:
          TARGET: \${{ github.ref }}
        run: echo "$TARGET"
`;

describe("check-actions-pinned", () => {
  test("passes a workflow that satisfies all hardening rules", () => {
    const res = runGate(VALID_WORKFLOW);
    expect(res.exitCode).toBe(0);
    expect(new TextDecoder().decode(res.stdout)).toContain("1 action reference(s)");
  });

  test("rejects missing concurrency block", () => {
    const res = runGate(VALID_WORKFLOW.replace(/concurrency:[\s\S]*?cancel-in-progress: false\n\n/, ""));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("no top-level concurrency: block");
  });

  test("rejects missing FORCE_JAVASCRIPT_ACTIONS_TO_NODE24", () => {
    const res = runGate(VALID_WORKFLOW.replace('  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: "true"\n', ""));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("FORCE_JAVASCRIPT_ACTIONS_TO_NODE24");
  });

  test("rejects floating ubuntu-latest runner", () => {
    const res = runGate(VALID_WORKFLOW.replace("ubuntu-24.04", "ubuntu-latest"));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("floating runner ubuntu-latest");
  });

  test("rejects inline expression interpolation in run scripts", () => {
    const res = runGate(VALID_WORKFLOW.replace('echo "$TARGET"', 'echo "${{ matrix.job }}"'));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("inline expression");
  });

  test("rejects untrusted expression interpolation in run scripts", () => {
    const res = runGate(VALID_WORKFLOW.replace('echo "$TARGET"', 'echo "${{ github.event.pull_request.title }}"'));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("untrusted expression");
  });

  test("rejects actions/checkout without persist-credentials: false", () => {
    const res = runGate(VALID_WORKFLOW.replace("        with:\n          persist-credentials: false\n", ""));
    expect(res.exitCode).toBe(1);
    expect(new TextDecoder().decode(res.stderr)).toContain("persist-credentials: false");
  });
});
