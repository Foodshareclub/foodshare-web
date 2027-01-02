/**
 * Acceptance fixtures for the convergence-gated mirror gate (t_52a67608).
 *
 * The gate (scripts/check-vendored-converged.ts) keeps the byte-exact
 * comparison against the backend's LIVE origin/main, but a pure-lag
 * divergence (backend moved, operator-side sync not landed yet) waits
 * in-run instead of failing the window; an only-in-web divergence (the
 * dangling class) fails immediately; budget exhaustion fails red.
 *
 * Scenarios (run with --wait-seconds 4 --poll-seconds 1, per the plan):
 *
 *   (i)   converged mirror            -> exit 0, CONVERGED
 *   (ii)  lag + sync lands mid-wait   -> exit 0, CONVERGED
 *   (iii) lag + no sync               -> exit 1, DIVERGED-BUDGET-EXHAUSTED (~6s)
 *   (iv)  only-in-web stray file      -> exit 1, DIVERGED-IMMEDIATE (<3s)
 *   (v)   missing --backend-dir       -> exit 2 (usage)
 *
 * Plus: vendored-sync.ts's suggested commit message carries a machine-
 * readable Vendored-Source-Sha trailer (forensics only — the gate never
 * reads it).
 *
 * Order-independence: every test that mutates a fixture owns a fresh one
 * (beforeEach/afterEach), matching vendored-gate.test.ts. Tests that spawn
 * children carry explicit timeouts >= the child's own budget.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const GATE = "scripts/check-vendored-converged.ts";
const WAIT_ARGS = ["--wait-seconds", "4", "--poll-seconds", "1"];

// The vendored paths, in miniature (same constants as vendored-gate.test.ts).
const MIGRATION = "supabase/migrations/0001_init.sql";
const FUNCTION = "supabase/functions/api-v1-ai/index.ts";
const MONITOR = "scripts/external-monitor.sh";
const CONFIG = "supabase/config.toml";
const GUARD = "supabase/functions/api-v1-ai/lib/service-auth.ts";

const MIGRATION_V1 = "-- init\ncreate table listings (id bigint primary key);\n";
const FUNCTION_UNGUARDED = "export default { async POST(req) { return new Response('ok'); } };\n";
const FUNCTION_GUARDED =
  "import { requireServiceAuth } from './lib/service-auth';\n" +
  "export default { async POST(req) { requireServiceAuth(req); return new Response('ok'); } };\n";
const MONITOR_V1 = "#!/usr/bin/env bash\n# external monitor\n";
const CONFIG_V1 = "[functions.api-v1-ai]\nverify_jwt = false\n";
const GUARD_SRC =
  "export function requireServiceAuth(req: Request): void {\n  // service-role JWT only — user JWTs must not reach this route\n  throw new Error('service auth required');\n}\n";

// Lefthook exports GIT_DIR/GIT_WORK_TREE into hook jobs (pre-push runs this
// suite). An inherited GIT_DIR makes `git init --bare` in a fixture cwd write
// core.bare=true into the real checkout's config instead of the fixture.
// Strip every repo-location variable from fixture children.
const GIT_LOCATION_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
] as const;

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv() }).trim();
}

function writeRepoFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

interface GateResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runGate(fx: ConvergenceFixture, extra: string[] = []): GateResult {
  const args = [GATE, "--backend-dir", fx.backend, "--web-dir", fx.web, ...WAIT_ARGS, ...extra];
  try {
    const stdout = execFileSync("bun", args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: gitEnv(),
    });
    return { status: 0, stdout, stderr: "" };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 99, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

function lastLine(out: string): string {
  return out.trimEnd().split("\n").pop() ?? "";
}

/**
 * Two bare origins + clones (backend and web), so the gate's fetch/detach
 * mechanics run against real remotes exactly as they do in CI.
 */
class ConvergenceFixture {
  root = "";
  backend = "";
  web = "";

  setup(): void {
    this.root = mkdtempSync(join(tmpdir(), "vendored-convergence-"));
    const backendOrigin = join(this.root, "backend-origin.git");
    const webOrigin = join(this.root, "web-origin.git");
    mkdirSync(backendOrigin);
    git(backendOrigin, "init", "--bare", "-q", "-b", "main");
    mkdirSync(webOrigin);
    git(webOrigin, "init", "--bare", "-q", "-b", "main");
    this.backend = join(this.root, "backend");
    this.web = join(this.root, "web");
    git(this.root, "clone", "-q", backendOrigin, "backend");
    git(this.root, "clone", "-q", webOrigin, "web");
    for (const repo of [this.backend, this.web]) {
      git(repo, "config", "user.email", "t@t");
      git(repo, "config", "user.name", "t");
    }
  }

  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  /** Commit `rel` with `content` in `dir`. */
  commit(dir: string, rel: string, content: string): string {
    writeRepoFile(dir, rel, content);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", `fixture: ${rel}`);
    return git(dir, "rev-parse", "HEAD");
  }

  /** Push the base vendored tree in the backend and mirror it into web. */
  seedBaseMirror(): void {
    this.commit(this.backend, MIGRATION, MIGRATION_V1);
    this.commit(this.backend, FUNCTION, FUNCTION_UNGUARDED);
    this.commit(this.backend, MONITOR, MONITOR_V1);
    this.commit(this.backend, CONFIG, CONFIG_V1);
    git(this.backend, "push", "-q", "origin", "main");
    for (const [rel, content] of [
      [MIGRATION, MIGRATION_V1],
      [FUNCTION, FUNCTION_UNGUARDED],
      [MONITOR, MONITOR_V1],
      [CONFIG, CONFIG_V1],
    ]) {
      writeRepoFile(this.web, rel, content);
    }
    git(this.web, "add", "-A");
    git(this.web, "commit", "-q", "-m", "fixture: base mirror");
    git(this.web, "push", "-q", "origin", "main");
  }

  /** The backend advances past the mirror (the lag shape). */
  advanceBackend(): void {
    this.commit(this.backend, FUNCTION, FUNCTION_GUARDED);
    git(this.backend, "push", "-q", "origin", "main");
  }

  /** The operator-side sync loop lands the catch-up sync. */
  landSync(): void {
    writeRepoFile(this.web, FUNCTION, FUNCTION_GUARDED);
    git(this.web, "add", "-A");
    git(this.web, "commit", "-q", "-m", "chore(vendored): sync from backend");
    git(this.web, "push", "-q", "origin", "main");
  }
}

describe("check-vendored-converged — the convergence-gated mirror gate", () => {
  const fx = new ConvergenceFixture();
  beforeEach(() => fx.setup());
  afterEach(() => fx.cleanup());

  test("(i) converged mirror exits 0 with CONVERGED", { timeout: 30_000 }, () => {
    fx.seedBaseMirror();
    const r = runGate(fx);
    expect(r.status).toBe(0);
    expect(lastLine(r.stdout)).toBe("CONVERGED");
  });

  test("(ii) lag + sync lands mid-wait converges", { timeout: 30_000 }, async () => {
    fx.seedBaseMirror();
    fx.advanceBackend();
    const proc = Bun.spawn(["bun", GATE, "--backend-dir", fx.backend, "--web-dir", fx.web, ...WAIT_ARGS], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnv(),
    });
    // Let the gate establish its baseline and enter the wait loop, then the
    // sync loop lands the catch-up — the window the old gate lost.
    await Bun.sleep(1500);
    fx.landSync();
    const status = await proc.exited;
    const out = await new Response(proc.stdout).text();
    expect(status).toBe(0);
    expect(lastLine(out)).toBe("CONVERGED");
  });

  test("(iii) lag + no sync exhausts the budget red", { timeout: 30_000 }, () => {
    fx.seedBaseMirror();
    fx.advanceBackend();
    const started = Date.now();
    const r = runGate(fx);
    const elapsed = Date.now() - started;
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("DIVERGED-BUDGET-EXHAUSTED");
    // The 4s budget plus child startup — not a hang, and not an early give-up.
    expect(elapsed).toBeLessThan(9_000);
    expect(elapsed).toBeGreaterThanOrEqual(3_000);
  });

  test("(iv) only-in-web stray fails immediately, never waits", { timeout: 30_000 }, () => {
    fx.seedBaseMirror();
    // The dangling-42c2b998 direction: web carries a file backend main lacks.
    fx.commit(fx.web, GUARD, GUARD_SRC);
    git(fx.web, "push", "-q", "origin", "main");
    const started = Date.now();
    const r = runGate(fx);
    const elapsed = Date.now() - started;
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(GUARD);
    expect(lastLine(r.stdout)).toBe("DIVERGED-IMMEDIATE");
    expect(elapsed).toBeLessThan(3_000);
  });

  test("(v) missing --backend-dir is a usage error", { timeout: 30_000 }, () => {
    let status = 0;
    let stderr = "";
    try {
      execFileSync("bun", [GATE, "--web-dir", "somewhere"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: gitEnv(),
      });
    } catch (e) {
      const err = e as { status?: number; stderr?: string };
      status = err.status ?? 99;
      stderr = err.stderr ?? "";
    }
    expect(status).toBe(2);
    expect(stderr).toContain("usage:");
  });
});

describe("vendored-sync — the suggested commit-message trailer", () => {
  const fx = new ConvergenceFixture();
  beforeEach(() => fx.setup());
  afterEach(() => fx.cleanup());

  test("prints a machine-readable Vendored-Source-Sha trailer", { timeout: 30_000 }, () => {
    fx.seedBaseMirror();
    // Run the CLI in a sandbox so its web root (the directory the script
    // lives in) is a temp dir — never the real tree.
    const sandbox = mkdtempSync(join(fx.root, "sync-sandbox-"));
    mkdirSync(join(sandbox, "scripts"), { recursive: true });
    cpSync(join(REPO_ROOT, "scripts", "vendored-sync.ts"), join(sandbox, "scripts", "vendored-sync.ts"));
    cpSync(join(REPO_ROOT, "scripts", "check-vendored.ts"), join(sandbox, "scripts", "check-vendored.ts"));
    const out = execFileSync("bun", [join(sandbox, "scripts", "vendored-sync.ts"), "--backend-dir", fx.backend], {
      cwd: sandbox,
      encoding: "utf8",
      env: gitEnv(),
    });
    expect(out).toMatch(/^Vendored-Source-Sha: [0-9a-f]{40}$/m);
    expect(out).toContain("chore(vendored): sync backend");
  });
});
