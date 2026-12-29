import { existsSync } from "bun:fs";
import { mkdtemp, rm } from "bun:fs/promises";
import { tmpdir } from "bun:os";
import { dirname, join } from "bun:path";

/** An owned PostgreSQL 17 cluster, never a connection to an existing database. */
export async function withDisposablePostgres<T>(
  run: (
    sql: (source: string) => Promise<string>,
    sqlInDatabase: (database: string) => (source: string) => Promise<string>,
  ) => Promise<T>,
): Promise<T> {
  if (process.getuid?.() === 0) throw new Error("Disposable PostgreSQL must run as a non-root user");
  const bin =
    process.env.FS_TEST_POSTGRES_BIN ??
    (existsSync("/usr/lib/postgresql/17/bin/initdb")
      ? "/usr/lib/postgresql/17/bin"
      : dirname(Bun.which("initdb") ?? ""));
  if (!["initdb", "pg_ctl", "psql"].every((name) => existsSync(join(bin, name)))) {
    throw new Error("PostgreSQL 17 test tools are missing; set FS_TEST_POSTGRES_BIN to their bin directory");
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PG")));
  async function command(name: string, args: string[], input?: string, timeoutMs = 60_000): Promise<string> {
    const p = Bun.spawn([join(bin, name), ...args], {
      env: { ...env, PGCONNECT_TIMEOUT: "5" },
      stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe",
      stderr: "pipe",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, timeoutMs);
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    clearTimeout(timer);
    if (timedOut) {
      throw new Error(`${name} timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    if (code !== 0) throw new Error(`${name} failed: ${err || out}`);
    return out.trim();
  }
  if (!/\(PostgreSQL\) 17\./.test(await command("pg_ctl", ["--version"]))) {
    throw new Error("Database contracts require PostgreSQL 17");
  }
  const directory = await mkdtemp(join(process.env.RUNNER_TEMP ?? tmpdir(), "fs-pg-"));
  const data = join(directory, "data");
  // PostgreSQL's socket limit is measured in bytes, including its filename.
  if (Buffer.byteLength(directory) > 85) {
    await rm(directory, { recursive: true });
    throw new Error("Use a shorter RUNNER_TEMP path for the disposable PostgreSQL socket");
  }
  // Nested helpers (notably the oracle applier) spawn bare `psql`. Resolve it
  // against this same owned bin directory instead of whatever the runner's
  // service PATH happens to contain: the test suite must not depend on the
  // host having a psql shim installed, and must never reach a different major
  // version than the cluster it is testing.
  const previousPath = process.env.PATH;
  process.env.PATH = previousPath ? `${bin}:${previousPath}` : bin;
  let runFailed = false;
  try {
    // The cluster is thrown away, so durability buys nothing. On the pool
    // runners initdb's fsyncs took 20-30 s and pushed the lifecycle tests
    // past their deadline (run 44593617681); skipping them is deterministic.
    await command("initdb", ["-D", data, "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8", "--no-sync"]);
    // The concurrent-claim race tests run 6 worker pools of 2 connections
    // plus the shared 4-connection pool (16 in flight); 25 leaves headroom
    // for the applier running in the same cluster. Resetting the schema corpus
    // drops several hundred relations in one transaction, which needs more
    // lock slots than the default 64 provides.
    const conf = Bun.file(join(data, "postgresql.conf"));
    await Bun.write(
      conf,
      `${await conf.text()}\nlisten_addresses = ''\nunix_socket_directories = '${directory.replaceAll("'", "''")}'\nshared_buffers = '16MB'\nmax_connections = 25\nmax_locks_per_transaction = 256\nfsync = off\nsynchronous_commit = off\nfull_page_writes = off\n`,
    );
    await command("pg_ctl", ["-D", data, "-l", join(directory, "server.log"), "-w", "start"]);
    const connection = (database: string) => (source: string) =>
      command(
        "psql",
        ["-h", directory, "-U", "postgres", "-d", database, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", "-"],
        source,
      );
    try {
      return await run(connection("postgres"), connection);
    } catch (error) {
      runFailed = true;
      throw error;
    }
  } finally {
    try {
      // If stopping fails, retain the owned directory instead of deleting a live cluster.
      if (existsSync(join(data, "postmaster.pid"))) {
        // The cluster is disposable and has fsync off, so there is no durable
        // data to flush. Fast shutdown waits for every backend to exit, which on
        // a contended pool runner outlived a 30 s deadline after all tests had
        // passed and failed run 49435945972 during teardown. Immediate shutdown
        // does not wait for busy backends, and -w still waits for the postmaster
        // to exit before the directory is removed.
        await command("pg_ctl", ["-D", data, "-m", "immediate", "-w", "-t", "25", "stop"], undefined, 30_000);
      }
      await rm(directory, { recursive: true });
    } catch (cleanupError) {
      // Do not hide the callback's failure behind a teardown error; a failed
      // stop retains the directory for inspection.
      if (!runFailed) throw cleanupError;
      console.error(`disposable PostgreSQL cleanup failed: ${cleanupError}`);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  }
}
