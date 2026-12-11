import { assertEquals } from "@std/assert";
import { VAULT_PRELOAD_NAMES } from "../_shared/vault-secret-names.ts";

/**
 * F-021: a secret that lives in Vault must not be resolved by a bare
 * `Deno.env.get("NAME")` or `Deno.env["NAME"]`. It must go through
 * `getSecret()` or `getSecretSync()` first, with the environment kept only as
 * the fallback tail. Two sites are documented exceptions:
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
 * preceded, in the same statement, by a Vault lookup for that name. The
 * fallback tails (`getSecretSync("X") || Deno.env.get("X")`) are allowed, as
 * is the one legacy alias `BOT_TOKEN` -> `TELEGRAM_BOT_TOKEN`, while a bare read
 * or a lookup for another name is not.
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

Deno.test("every production Vault name is Vault-first or a documented exception", async () => {
  const files = await collectProductionFiles(PRODUCTION_ROOT);
  assertEquals(files.length > 100, true, "the production scan found too few files");
  assertEquals(findDirectReads(files), []);
});
