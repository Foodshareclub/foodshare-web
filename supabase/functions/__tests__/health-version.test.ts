import { assertEquals } from "@std/assert";
import { HEALTH_VERSION } from "../_shared/health/types.ts";

Deno.test("the health version is the release's version", async () => {
  const pkg = JSON.parse(
    await Deno.readTextFile(new URL("../../../package.json", import.meta.url)),
  ) as { version?: string };

  // Every health payload states this version, and a payload that names a
  // release nobody built is a false statement in the response an operator
  // reads to find out what is running. The package owns the number; this
  // keeps the constant from drifting away from it.
  assertEquals(HEALTH_VERSION, pkg.version);
});
