/**
 * Referral storage signature pins (t_eb4a5a68).
 *
 * The migration is the enforcement surface — there is no parallel TS
 * implementation to drift — so these tests pin the CONTRACT the behavioral
 * suite depends on: table shape, the three RLS policies, the RPC-only
 * privilege revoke, the parameterless SECURITY DEFINER mint with random
 * Crockford-base32 codes, first-touch-wins attribution, and the erasure
 * registry rows.
 *
 * Behavioral cases (mint-once, attribute-once, revoked rejection, RLS
 * owner-read) run against a scratch PostgreSQL 17 in
 * scripts/test-referral-storage.ts — the deno suite is DB-free by design,
 * the same split as signup-velocity.test.ts / signup-velocity-postgres.test.ts.
 */

import { assert } from "@std/assert";

const MIGRATION = new URL(
  "../../migrations/20270106000000_referral_storage.sql",
  import.meta.url,
);

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

Deno.test("migration: referral tables carry the card's exact shape", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("CREATE TABLE IF NOT EXISTS public.referral_codes ("),
    "referral_codes missing (or not re-apply safe)",
  );
  assert(sql.includes("code text PRIMARY KEY"), "code must be the PK (the mint retry rides it)");
  assert(
    sql.includes("inviter_id uuid NOT NULL REFERENCES public.profiles(id)"),
    "inviter_id shape wrong",
  );
  assert(sql.includes("revoked_at timestamptz"), "revoked_at missing");
  assert(
    sql.includes("CREATE TABLE IF NOT EXISTS public.referral_attributions ("),
    "referral_attributions missing (or not re-apply safe)",
  );
  assert(
    sql.includes("id uuid PRIMARY KEY DEFAULT gen_random_uuid()"),
    "attribution id shape wrong",
  );
  assert(
    sql.includes("code text NOT NULL REFERENCES public.referral_codes(code) ON DELETE CASCADE"),
    "attribution code FK must cascade with the inviter's erased code",
  );
  assert(
    sql.includes("invitee_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id)"),
    "invitee_id must be UNIQUE — first-touch-wins is structural, not procedural",
  );
  assert(
    sql.includes("attributed_at timestamptz NOT NULL DEFAULT now()"),
    "attributed_at shape wrong",
  );
  assert(
    sql.includes("CREATE INDEX IF NOT EXISTS referral_codes_inviter_idx"),
    "owner-read index missing (RLS read would seq-scan)",
  );
});

Deno.test("migration: RLS is owner-read plus admin, with no user write policies", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;"),
    "referral_codes RLS missing",
  );
  assert(
    sql.includes("ALTER TABLE public.referral_attributions ENABLE ROW LEVEL SECURITY;"),
    "referral_attributions RLS missing",
  );
  assert(
    sql.includes("CREATE POLICY referral_codes_owner_read") &&
      sql.includes("USING (inviter_id = auth.uid())"),
    "inviter owner-read policy missing",
  );
  assert(
    sql.includes("CREATE POLICY referral_codes_admin_all") &&
      sql.includes("USING (public.is_admin())"),
    "admin-full policy missing on referral_codes",
  );
  assert(
    sql.includes("CREATE POLICY referral_attributions_owner_read") &&
      sql.includes("USING (invitee_id = auth.uid())"),
    "invitee owner-read policy missing",
  );
  assert(!sql.includes("FOR INSERT"), "no INSERT policy — writes are RPC-only");
  assert(!sql.includes("FOR UPDATE"), "no UPDATE policy — writes are RPC-only");
  assert(!sql.includes("FOR DELETE"), "no DELETE policy — writes are RPC-only");
});

Deno.test("migration: client write grants are revoked (RPC-only is the privilege layer too)", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  for (const table of ["referral_codes", "referral_attributions"]) {
    assert(
      sql.includes(`REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated;`),
      `${table}: default-privilege grants not revoked (rls-audit ratchet would redden)`,
    );
    assert(
      sql.includes(`GRANT SELECT ON public.${table} TO authenticated;`),
      `${table}: owner-read SELECT missing`,
    );
    assert(
      sql.includes(`GRANT ALL ON public.${table} TO service_role;`),
      `${table}: service_role access missing (growth dashboard)`,
    );
  }
});

Deno.test("migration: mint is parameterless, SECURITY DEFINER, and random", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("CREATE OR REPLACE FUNCTION public.mint_referral_code()"),
    "mint signature missing",
  );
  assert(
    !/mint_referral_code\([^)]+\)/.test(sql),
    "mint must take NO parameter — cannot mint for others",
  );
  assert(sql.includes("RETURNS text"), "mint return type wrong");
  assert(
    sql.includes("SECURITY DEFINER"),
    "mint must be SECURITY DEFINER (sole client write path)",
  );
  assert(sql.includes("SET search_path = ''"), "mint must pin search_path");
  assert(
    sql.includes(`'${CROCKFORD}'`),
    "Crockford base32 alphabet missing (no I, L, O, U)",
  );
  assert(
    sql.includes("extensions.gen_random_bytes(12)"),
    "codes must come from the CSPRNG, schema-qualified (search_path is pinned empty)",
  );
  assert(!sql.includes("v_caller::text"), "code must NOT be derived from the user id");
  assert(!sql.includes("md5(") && !sql.includes("sha256("), "no hash-derived codes");
  assert(sql.includes("WHEN unique_violation"), "PK collision retry missing");
  assert(sql.includes("v_attempt > 5"), "retry must be bounded");
});

Deno.test("migration: attribute is first-touch-wins with revoked rejection", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("CREATE OR REPLACE FUNCTION public.attribute_referral(p_code text)"),
    "attribute signature missing",
  );
  assert(sql.includes("RETURNS boolean"), "attribute return type wrong");
  assert(sql.includes("SECURITY DEFINER"), "attribute must be SECURITY DEFINER");
  assert(sql.includes("SET search_path = ''"), "attribute must pin search_path");
  assert(sql.includes("AND revoked_at IS NULL"), "revoked codes must not attribute");
  assert(
    sql.includes("ON CONFLICT (invitee_id) DO NOTHING"),
    "first-touch-wins must be structural (ON CONFLICT DO NOTHING)",
  );
  assert(sql.includes("GET DIAGNOSTICS v_rows = ROW_COUNT"), "rowcount capture missing");
  assert(sql.includes("RETURN v_rows = 1"), "must return rowcount = 1 (replay => false)");
});

Deno.test("migration: RPC execute grants are user-facing, anon-free", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  for (const sig of ["mint_referral_code()", "attribute_referral(text)"]) {
    assert(
      sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;`),
      `${sig}: initprivileges PUBLIC grant not stripped (product_events pattern)`,
    );
    assert(
      sql.includes(`GRANT EXECUTE ON FUNCTION public.${sig} TO authenticated, service_role;`),
      `${sig}: execute grant missing (new routines default to service-role only)`,
    );
  }
});

Deno.test("migration: referral tables are registered for erasure (delete)", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("('referral_codes', 'inviter_id', 'delete',"),
    "referral_codes not registered for erasure",
  );
  assert(
    sql.includes("('referral_attributions', 'invitee_id', 'delete',"),
    "referral_attributions not registered for erasure",
  );
  assert(
    sql.includes("ON CONFLICT (table_name, user_column) DO NOTHING"),
    "registry seed must be re-apply safe",
  );
});
