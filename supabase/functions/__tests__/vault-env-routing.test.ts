import { assertEquals } from "@std/assert";
import { VAULT_PRELOAD_NAMES } from "../_shared/vault-secret-names.ts";

/**
 * F-021: a secret that lives in Vault must not be resolved by a bare
 * `Deno.env.get("NAME")` or `Deno.env["NAME"]`. It must go through
 * `getSecret()` or `getSecretSync()` first. `getSecretSync()` already falls
 * back to the environment, so a same-name `Deno.env.get` after it is redundant
 * and rejected by `findRedundantSyncTails`. Two sites are documented exceptions:
 *
 * - `_shared/supabase.ts` builds the service-role client that the Vault RPC
 *   itself runs through, so it cannot resolve its own URL and key through
 *   that client.
 * - `api-v1-notifications/lib/auth.ts` has one env-first statement in
 *   `resolveInternalSecret()` on purpose; the database trigger reads the same
 *   copy, and the Vault value is the fallback.
 *
 * This test scans production TypeScript only. Test files are excluded.
 */

const PRODUCTION_ROOT = new URL("../", import.meta.url);
const EXCLUDED_DIRECTORIES = new Set(["__tests__", "node_modules", "vendor"]);
const AUDITED_FALLBACK = "_shared/vault.ts";

const DOCUMENTED_EXCEPTIONS = new Map<string, ReadonlySet<string>>([
  [
    "_shared/supabase.ts",
    new Set(["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]),
  ],
]);

/** The one env-first statement F-021 documents. */
const DOCUMENTED_STATEMENTS = new Map<string, RegExp>([
  [
    "api-v1-notifications/lib/auth.ts",
    /const fromEnv = Deno\.env\.get\("INTERNAL_SERVICE_SECRET"\) \|\|\s*Deno\.env\.get\("WEBHOOK_SECRET"\)/,
  ],
]);

const VAULT_NAMES = new Set<string>(VAULT_PRELOAD_NAMES);
const VAULT_ALIASES = new Map<string, ReadonlySet<string>>([
  ["TELEGRAM_BOT_TOKEN", new Set(["BOT_TOKEN"])],
]);

const LITERAL_ENV_READS = [
  /\bDeno\.env\.get\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
  /\bDeno\.env\.get\(\s*["']([A-Z][A-Z0-9_]*)["']\s*as\s+const\s*\)/g,
  /\bDeno\.env\.get\(\s*`([A-Z][A-Z0-9_]*)`\s*\)/g,
  /\bDeno\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
  /\bDeno\.env\.toObject\(\)\s*\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
];

interface SourceFile {
  path: string;
  source: string;
}

interface DirectRead {
  path: string;
  line: number;
  name: string;
}

interface RedundantTail {
  path: string;
  line: number;
  name: string;
}

/** A same-name environment read after getSecretSync, which already falls back. */
const REDUNDANT_SYNC_TAIL =
  /\(?\s*getSecretSync\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\)\s*\)?\s*(?:\|\||\?\?)\s*\(?\s*Deno\.env\.get\(\s*["'`]\1["'`](?:\s+as\s+const)?\s*\)\s*!?\s*\)?/g;

/** Keep newlines and offsets stable, but drop comment text. */
function blankComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (match) => " ".repeat(match.length));
}

/** The statement around an index, bounded by semicolons. */
function statementAround(source: string, index: number): { start: number; text: string } {
  const start = source.lastIndexOf(";", index - 1) + 1;
  let end = source.indexOf(";", index);
  if (end === -1) end = source.length;
  return { start, text: source.slice(start, end + 1) };
}

/**
 * A direct read is a literal `Deno.env` read of a Vault name that is not
 * preceded, in the same statement, by a Vault lookup for that name. A fallback
 * tail (`getSecretSync("X") || Deno.env.get("X")`) still counts as Vault-first
 * for this scan, but it is redundant and rejected separately by
 * `findRedundantSyncTails`. The one legacy alias `BOT_TOKEN` ->
 * `TELEGRAM_BOT_TOKEN` is allowed, while a bare read or a lookup for another
 * name is not.
 */
export function findDirectReads(files: readonly SourceFile[]): DirectRead[] {
  const violations: DirectRead[] = [];
  for (const { path, source } of files) {
    if (path === AUDITED_FALLBACK) continue;
    const code = blankComments(source);
    for (const pattern of LITERAL_ENV_READS) {
      pattern.lastIndex = 0;
      for (const match of code.matchAll(pattern)) {
        const name = match[1];
        if (!VAULT_NAMES.has(name)) continue;
        if (DOCUMENTED_EXCEPTIONS.get(path)?.has(name)) continue;
        const statement = statementAround(code, match.index);
        if (DOCUMENTED_STATEMENTS.get(path)?.test(statement.text)) continue;
        const before = code.slice(statement.start, match.index);
        const sameNameCall = new RegExp(
          `\\b(?:ctx\\.)?getSecret(?:Sync)?\\(\\s*["']${name}["']\\s*\\)`,
        ).test(before);
        const aliasCall = [...(VAULT_ALIASES.get(name) ?? [])].some((alias) =>
          new RegExp(
            `\\b(?:ctx\\.)?getSecret(?:Sync)?\\(\\s*["']${alias}["']\\s*\\)`,
          ).test(before)
        );
        if (sameNameCall || aliasCall) continue;
        violations.push({
          path,
          line: code.slice(0, match.index).split("\n").length,
          name,
        });
      }
    }
  }
  return violations;
}

/**
 * Find a repeated environment fallback after getSecretSync. The function
 * already returns the environment value when the Vault value is absent, so the
 * extra read is dead code and hides which lookup owns the fallback.
 */
export function findRedundantSyncTails(files: readonly SourceFile[]): RedundantTail[] {
  const violations: RedundantTail[] = [];
  for (const { path, source } of files) {
    if (path === AUDITED_FALLBACK) continue;
    const code = blankComments(source);
    REDUNDANT_SYNC_TAIL.lastIndex = 0;
    for (const match of code.matchAll(REDUNDANT_SYNC_TAIL)) {
      // getSecretSync deliberately returns undefined for R2_ names, so their
      // environment tail is the only fallback and is not redundant.
      if (match[1].startsWith("R2_")) continue;
      violations.push({
        path,
        line: code.slice(0, match.index).split("\n").length,
        name: match[1],
      });
    }
  }
  return violations;
}

async function collectProductionFiles(dir: URL, prefix = ""): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isDirectory) {
      if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      files.push(
        ...await collectProductionFiles(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`),
      );
    } else if (entry.isFile && entry.name.endsWith(".ts")) {
      files.push({
        path: `${prefix}${entry.name}`,
        source: await Deno.readTextFile(new URL(entry.name, dir)),
      });
    }
  }
  return files;
}

Deno.test("the direct-read scan catches every bare literal Vault read", () => {
  const bare = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = Deno.env.get("GROQ_API_KEY") || "";',
  }]);
  assertEquals(bare.length, 1);
  assertEquals(bare[0].name, "GROQ_API_KEY");

  const bracket = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = Deno.env["GROQ_API_KEY"] || "";',
  }]);
  assertEquals(bracket.length, 1);

  const asserted = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = Deno.env.get("GROQ_API_KEY" as const) || "";',
  }]);
  assertEquals(asserted.length, 1);

  const template = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = Deno.env.get(`GROQ_API_KEY`) || "";',
  }]);
  assertEquals(template.length, 1);

  const object = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = Deno.env.toObject()["GROQ_API_KEY"] || "";',
  }]);
  assertEquals(object.length, 1);

  const comment = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: '// getSecretSync("GROQ_API_KEY")\nconst key = Deno.env.get("GROQ_API_KEY") || "";',
  }]);
  assertEquals(comment.length, 1);

  const wrongName = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = getSecretSync("OTHER_SECRET") || Deno.env.get("GROQ_API_KEY") || "";',
  }]);
  assertEquals(wrongName.length, 1);

  // F-021 still treats the tail as Vault-first; the redundancy scan below
  // rejects it because getSecretSync already performs that fallback.
  const tail = findDirectReads([{
    path: "api-v1-test/index.ts",
    source: 'const key = getSecretSync("GROQ_API_KEY") || Deno.env.get("GROQ_API_KEY") || "";',
  }]);
  assertEquals(tail, []);

  const authBare = findDirectReads([{
    path: "api-v1-notifications/lib/auth.ts",
    source: 'const secret = Deno.env.get("WEBHOOK_SECRET");',
  }]);
  assertEquals(authBare.length, 1);

  const authDocumented = findDirectReads([{
    path: "api-v1-notifications/lib/auth.ts",
    source:
      'const fromEnv = Deno.env.get("INTERNAL_SERVICE_SECRET") ||\n  Deno.env.get("WEBHOOK_SECRET");',
  }]);
  assertEquals(authDocumented, []);
});

Deno.test("the redundancy scan catches only a same-name getSecretSync tail", () => {
  const same = findRedundantSyncTails([{
    path: "api-v1-test/index.ts",
    source: 'const key = getSecretSync("GROQ_API_KEY") ||\n  Deno.env.get("GROQ_API_KEY") || "";',
  }]);
  assertEquals(same.map((tail) => tail.name), ["GROQ_API_KEY"]);

  const nullish = findRedundantSyncTails([{
    path: "api-v1-test/index.ts",
    source:
      'const key = (getSecretSync(`GROQ_API_KEY`)) ?? (Deno.env.get("GROQ_API_KEY" as const))!;',
  }]);
  assertEquals(nullish.map((tail) => tail.name), ["GROQ_API_KEY"]);

  const r2 = findRedundantSyncTails([{
    path: "api-v1-test/index.ts",
    source: 'const key = getSecretSync("R2_ACCESS_KEY_ID") || Deno.env.get("R2_ACCESS_KEY_ID");',
  }]);
  assertEquals(r2, []);

  const alias = findRedundantSyncTails([{
    path: "api-v1-test/index.ts",
    source: 'const token = getSecretSync("TELEGRAM_BOT_TOKEN") || Deno.env.get("BOT_TOKEN");',
  }]);
  assertEquals(alias, []);

  const asyncRead = findRedundantSyncTails([{
    path: "api-v1-test/index.ts",
    source: 'const key = (await getSecret("GROQ_API_KEY")) || Deno.env.get("GROQ_API_KEY");',
  }]);
  assertEquals(asyncRead, []);
});

Deno.test("every production Vault name is Vault-first or a documented exception", async () => {
  const files = await collectProductionFiles(PRODUCTION_ROOT);
  assertEquals(files.length > 100, true, "the production scan found too few files");
  assertEquals(findDirectReads(files), []);
});

Deno.test("no production file repeats the environment fallback after getSecretSync", async () => {
  const files = await collectProductionFiles(PRODUCTION_ROOT);
  assertEquals(
    findRedundantSyncTails(files),
    [],
    "Remove the Deno.env.get tail: getSecretSync already falls back to the environment.",
  );
});
