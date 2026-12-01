import { assertEquals } from "@std/assert";
import {
  functionPath,
  FUNCTIONS_ROOT,
  isKnownService,
  RESERVED_SERVICE_NAMES,
  SERVICE_NAMES,
} from "../main/service-manifest.ts";

/** The function directories this repository deploys. */
async function deployedDirectories(): Promise<string[]> {
  const names: string[] = [];
  for await (const entry of Deno.readDir(new URL("../", import.meta.url))) {
    if (entry.isDirectory && !RESERVED_SERVICE_NAMES.includes(entry.name)) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

Deno.test("the manifest is exactly the functions this repository deploys", async () => {
  // A function directory missing from the manifest answers 404 when it is
  // live; a manifest entry with no directory answers 404 for a function that
  // was removed. Both are caught here, before a deployment, which is why the
  // runtime does not need to read the filesystem at all.
  assertEquals([...SERVICE_NAMES].sort(), await deployedDirectories());
});

Deno.test("the manifest has no duplicates and no reserved names", () => {
  assertEquals(new Set(SERVICE_NAMES).size, SERVICE_NAMES.length);
  for (const reserved of RESERVED_SERVICE_NAMES) {
    assertEquals(SERVICE_NAMES.includes(reserved), false, reserved);
  }
});

Deno.test("deployed names are known and anything else is not", () => {
  assertEquals(isKnownService("api-v1-health"), true);
  assertEquals(isKnownService("api-v1-products"), true);
  assertEquals(isKnownService("telegram-bot-foodshare"), true);
  // A typo, a removed function and a name that is only shape-valid all answer
  // the same way: not a function this deployment serves.
  assertEquals(isKnownService("api-v1-product"), false);
  assertEquals(isKnownService("health"), false);
  assertEquals(isKnownService("api-v1-removed"), false);
  assertEquals(isKnownService(""), false);
});

Deno.test("the router's path is the functions root, with one owner", async () => {
  assertEquals(functionPath("api-v1-health"), `${FUNCTIONS_ROOT}/api-v1-health`);

  // The registry's root and the mount that provides it are one contract. The
  // storage service mounts the same directory at a different target, so the
  // exact functions line is asserted rather than the first line naming it.
  const compose = await Deno.readTextFile(new URL("../../../compose.yaml", import.meta.url));
  const mounts = compose.split("\n").map((line) => line.trim());
  assertEquals(mounts.includes(`- ./volumes/functions:${FUNCTIONS_ROOT}:Z`), true);
});
