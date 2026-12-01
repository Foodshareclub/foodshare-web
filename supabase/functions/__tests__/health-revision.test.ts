import { assertEquals } from "@std/assert";
import { resolveDeployedRevision } from "../_shared/health/revision.ts";

const SHA = "aa650bdca572c5026d89adcda51df62086f82830";

function reading(value: string | undefined): (name: string) => string | undefined {
  return (name) => (name === "SENTRY_RELEASE" ? value : undefined);
}

Deno.test("the deploy's release names the running revision", () => {
  assertEquals(resolveDeployedRevision(reading(SHA)), SHA);
  assertEquals(resolveDeployedRevision(reading(SHA.toUpperCase())), SHA);
  assertEquals(resolveDeployedRevision(reading(SHA.slice(0, 7))), SHA.slice(0, 7));
  // Sentry releases can be scoped: the scope is dropped, the SHA is kept.
  assertEquals(resolveDeployedRevision(reading(`backend@${SHA}`)), SHA);
  assertEquals(resolveDeployedRevision(reading(`  ${SHA}\n`)), SHA);
});

Deno.test("no release or a value that is not a revision resolves to null", () => {
  for (
    const value of [
      undefined,
      "",
      "   ",
      "local",
      "production",
      "3.0.2",
      "main",
      SHA.slice(0, 6),
      SHA + "0",
      "g".repeat(40),
    ]
  ) {
    assertEquals(resolveDeployedRevision(reading(value)), null, String(value));
  }
});
