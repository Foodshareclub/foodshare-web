import { assertEquals } from "@std/assert";
import {
  createServiceDirectory,
  type DirectoryEntry,
  type DirectoryLister,
  functionPath,
  FUNCTIONS_ROOT,
  namesFromEntries,
} from "../main/service-directory.ts";

const ROOT = "/home/deno/functions";

function countingLister(result: string[] | Error, calls: { count: number } = { count: 0 }) {
  const lister: DirectoryLister = () => {
    calls.count += 1;
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
  return { lister, calls };
}

Deno.test("known directories answer true and everything else false", async () => {
  const { lister } = countingLister(["api-v1-health", "api-v1-products", "telegram-bot-foodshare"]);
  const directory = createServiceDirectory(lister, ROOT);

  assertEquals(await directory.isKnown("api-v1-health"), true);
  assertEquals(await directory.isKnown("telegram-bot-foodshare"), true);
  // A function that was removed, a typo, and a reserved name all answer the
  // same way: the name is not a deployed function.
  assertEquals(await directory.isKnown("api-v1-removed"), false);
  assertEquals(await directory.isKnown("api-v1-product"), false);
});

Deno.test("an unreadable directory is retried once per TTL and reported once", async () => {
  const calls = { count: 0 };
  const errors: unknown[] = [];
  let nowMs = 0;
  const directory = createServiceDirectory(
    () => {
      calls.count += 1;
      return Promise.reject(new Error("EIO"));
    },
    ROOT,
    30_000,
    () => nowMs,
    (error) => errors.push(error),
  );

  // `null`, never `false`: the router must fall through to the runtime rather
  // than answer 404 for a function it could not see.
  assertEquals(await directory.isKnown("api-v1-health"), null);
  assertEquals(await directory.isKnown("api-v1-health"), null);

  // A listing that stays unreadable is retried and reported once per TTL, not
  // on every request. A fix that quietly stops looking is the failure this
  // module exists to remove, so the failure is reported rather than swallowed.
  assertEquals(calls.count, 1);
  assertEquals(errors.length, 1);

  nowMs += 30_000;
  assertEquals(await directory.isKnown("api-v1-health"), null);
  assertEquals(calls.count, 2);
  assertEquals(errors.length, 2);
});

Deno.test("a failed refresh keeps the last known listing", async () => {
  const calls = { count: 0 };
  const errors: unknown[] = [];
  let fail = false;
  let nowMs = 0;
  const lister: DirectoryLister = () => {
    calls.count += 1;
    return fail ? Promise.reject(new Error("EIO")) : Promise.resolve(["api-v1-health"]);
  };
  const directory = createServiceDirectory(
    lister,
    ROOT,
    30_000,
    () => nowMs,
    (error) => errors.push(error),
  );

  assertEquals(await directory.isKnown("api-v1-health"), true);
  fail = true;
  nowMs += 60_000; // past the TTL, so the failed refresh is attempted
  assertEquals(await directory.isKnown("api-v1-health"), true);
  assertEquals(calls.count, 2);
  assertEquals(errors.length, 1);
});

Deno.test("the listing is reused within the TTL and refreshable after it", async () => {
  const calls = { count: 0 };
  let names = ["api-v1-health"];
  let nowMs = 0;
  const lister: DirectoryLister = () => {
    calls.count += 1;
    return Promise.resolve(names);
  };
  const directory = createServiceDirectory(lister, ROOT, 30_000, () => nowMs);

  assertEquals(await directory.isKnown("api-v1-health"), true);
  assertEquals(await directory.isKnown("api-v1-health"), true);
  assertEquals(calls.count, 1);

  // A newly deployed function is picked up once the TTL has elapsed.
  names = ["api-v1-health", "api-v1-new"];
  nowMs += 29_999;
  assertEquals(await directory.isKnown("api-v1-new"), false);
  assertEquals(calls.count, 1);

  nowMs += 1;
  assertEquals(await directory.isKnown("api-v1-new"), true);
  assertEquals(calls.count, 2);
});

Deno.test("concurrent lookups share one directory listing", async () => {
  const calls = { count: 0 };
  const { lister } = countingLister(["api-v1-health"], calls);
  const directory = createServiceDirectory(lister, ROOT);

  const answers = await Promise.all([
    directory.isKnown("api-v1-health"),
    directory.isKnown("api-v1-removed"),
    directory.isKnown("api-v1-health"),
  ]);

  assertEquals(answers, [true, false, true]);
  assertEquals(calls.count, 1);
});

Deno.test("directory entries are filtered to directories", async () => {
  async function* entries(): AsyncGenerator<DirectoryEntry> {
    yield { name: "api-v1-health", isDirectory: true };
    yield { name: "deno.json", isDirectory: false };
    yield { name: "api-v1-products", isDirectory: true };
    yield { name: "_shared", isDirectory: true };
  }

  assertEquals(await namesFromEntries(entries()), [
    "api-v1-health",
    "api-v1-products",
    "_shared",
  ]);
});

Deno.test("an unreadable directory yields no names rather than an empty set", async () => {
  const failing: AsyncIterable<DirectoryEntry> = {
    [Symbol.asyncIterator]: (): AsyncIterator<DirectoryEntry> => {
      throw new Error("EIO");
    },
  };

  // The rejection is what the registry treats as "cannot tell", so it must
  // surface here rather than read as an empty listing.
  let rejected = false;
  try {
    await namesFromEntries(failing);
  } catch {
    rejected = true;
  }
  assertEquals(rejected, true);
});

Deno.test("the router's path is the functions root, with one owner", () => {
  assertEquals(functionPath("api-v1-health"), `${FUNCTIONS_ROOT}/api-v1-health`);
  assertEquals(FUNCTIONS_ROOT, "/home/deno/functions");
});

Deno.test("the functions root is the path compose mounts the directory at", async () => {
  const compose = await Deno.readTextFile(new URL("../../../compose.yaml", import.meta.url));
  const mounts = compose.split("\n").map((line) => line.trim());

  // The registry reads this path inside the container. If the mount moves and
  // the root does not, every listing fails, and a fail-open registry would
  // silently restore the 500s it was added to remove. The storage service
  // mounts the same directory at a different target, which is why the exact
  // line is asserted rather than the first line naming the directory.
  assertEquals(mounts.includes(`- ./volumes/functions:${FUNCTIONS_ROOT}:Z`), true);
});
