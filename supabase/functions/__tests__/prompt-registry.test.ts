/**
 * Prompt registry gate (t_2097cb84).
 *
 * The registry (`_shared/prompts/registry.ts`) is the single versioned home
 * for every LLM prompt the backend sends. This test makes prompt changes
 * reviewed by construction:
 *
 *   1. Every version's `contentSha256` is recomputed from `content`. Editing
 *      prompt bytes without bumping the version (and the hash) fails here.
 *   2. Every registry version has exactly one row in `CHANGELOG.md`, and
 *      every changelog row maps to a registry version. A change without a
 *      history row fails here.
 *   3. Versions are unique and strictly ordered per prompt; the active
 *      (last) version is the one call sites serve.
 *   4. Evaluated prompts record a well-formed eval fingerprint per version.
 *
 * Together with PR-based review and the cover-eval fingerprint baseline
 * (`__tests__/eval/`, t_8cf8287e), this is what makes "prompts versioned,
 * changes reviewed, rollback possible, eval deltas recorded" checkable
 * rather than aspirational.
 */
import { assert, assertEquals } from "@std/assert";

import { getActivePrompt, PROMPT_REGISTRY } from "../_shared/prompts/registry.ts";

const CHANGELOG = new URL("../_shared/prompts/CHANGELOG.md", import.meta.url);

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Parses `## <id>` sections into `{ id -> [versions in row order] }`. */
function changelogVersions(markdown: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^## ([a-z0-9-]+)$/.exec(line);
    if (heading) {
      current = heading[1];
      sections.set(current, []);
      continue;
    }
    if (!current) continue;
    const row = /^\| (\d+\.\d+\.\d+)\s+\|/.exec(line);
    if (row) sections.get(current)!.push(row[1]);
  }
  return sections;
}

Deno.test("prompt registry: every version's content hash matches its bytes", async () => {
  for (const [id, history] of Object.entries(PROMPT_REGISTRY)) {
    assert(history.length > 0, `${id}: empty history`);
    for (const entry of history) {
      assertEquals(
        await sha256(entry.content),
        entry.contentSha256,
        `${id}@${entry.version}: content bytes do not match contentSha256 — ` +
          "bump the version and the hash, and add a CHANGELOG.md row",
      );
      assert(entry.content.length > 0, `${id}@${entry.version}: empty content`);
      assert(entry.reason.length > 0, `${id}@${entry.version}: missing reason`);
      assert(
        /^\d{4}-\d{2}-\d{2}$/.test(entry.adoptedAt),
        `${id}@${entry.version}: adoptedAt must be ISO date`,
      );
    }
  }
});

Deno.test("prompt registry: versions unique and strictly increasing per prompt", () => {
  const compare = (a: string, b: string): number => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  for (const [id, history] of Object.entries(PROMPT_REGISTRY)) {
    for (let i = 1; i < history.length; i++) {
      assert(
        compare(history[i - 1].version, history[i].version) < 0,
        `${id}: version ${history[i].version} does not increase over ${history[i - 1].version}`,
      );
    }
  }
});

Deno.test("prompt registry: changelog rows match registry versions exactly", async () => {
  const markdown = await Deno.readTextFile(CHANGELOG);
  const sections = changelogVersions(markdown);
  const registryIds = Object.keys(PROMPT_REGISTRY);
  for (const id of registryIds) {
    assert(sections.has(id), `CHANGELOG.md missing section for ${id}`);
    const versions = PROMPT_REGISTRY[id as keyof typeof PROMPT_REGISTRY].map((e) => e.version);
    assertEquals(
      sections.get(id),
      versions,
      `${id}: CHANGELOG.md rows must match registry versions one-to-one, in order`,
    );
  }
  for (const id of sections.keys()) {
    assert(registryIds.includes(id), `CHANGELOG.md section ${id} has no registry entry`);
  }
});

Deno.test("prompt registry: evaluated prompts record a well-formed eval delta", () => {
  for (const [id, history] of Object.entries(PROMPT_REGISTRY)) {
    for (const entry of history) {
      if (!entry.evalDelta) continue;
      assert(
        /^[0-9a-f]{64}$/.test(entry.evalDelta.fingerprint),
        `${id}@${entry.version}: bad fingerprint`,
      );
      assert(entry.evalDelta.cases > 0, `${id}@${entry.version}: eval must name its case count`);
      assert(
        entry.evalDelta.source.length > 0,
        `${id}@${entry.version}: eval must cite its source`,
      );
      assert(
        entry.evalDelta.qualityMean >= 0 && entry.evalDelta.qualityMean <= 1,
        `${id}: qualityMean out of [0,1]`,
      );
      assert(
        entry.evalDelta.safetyMean >= 0 && entry.evalDelta.safetyMean <= 1,
        `${id}: safetyMean out of [0,1]`,
      );
    }
  }
  // The cover prompt is evaluated; its history must carry the delta, not omit it.
  const cover = PROMPT_REGISTRY["listing-cover" as keyof typeof PROMPT_REGISTRY];
  assert(
    cover[cover.length - 1].evalDelta,
    "listing-cover: active version must record an eval delta (harness t_8cf8287e)",
  );
});

Deno.test("prompt registry: getActivePrompt serves the last version", () => {
  for (const id of Object.keys(PROMPT_REGISTRY)) {
    const history = PROMPT_REGISTRY[id as keyof typeof PROMPT_REGISTRY];
    const active = getActivePrompt(id as keyof typeof PROMPT_REGISTRY);
    assertEquals(active.version, history[history.length - 1].version, `${id}: active version`);
    assertEquals(active.content, history[history.length - 1].content, `${id}: active content`);
  }
});
