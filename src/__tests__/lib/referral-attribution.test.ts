/**
 * Referral attribution acceptance tests (card t_40ec8d13).
 *
 * Proves the acceptance scenarios against the module contract:
 * 1. valid code → exactly one attribution (RPC true) + one referral_signup
 *    event (PII-free inviter_ref from referral_inviter_ref()) + one
 *    referral_landing event;
 * 2. replay → attribute_referral returns false → no second row/event;
 * 3. revoked/invalid code → RPC false → nothing written;
 * 4. pre-session (no exchangeCodeForSession yet) → no insert attempted —
 *    proven at the route level: the attribution call site lives inside the
 *    `!error` branch, so a failed exchange never reaches the RPC;
 * 5. inviter_ref lookup failure / malformed value → attribution stands, no
 *    signup event (the signup mirror is best-effort).
 *
 * The inviter reference comes from public.referral_inviter_ref()
 * (SECURITY DEFINER, migration 20270113000000) — referral_attributions has
 * no inviter_id column and the invitee cannot read referral_codes under RLS.
 * RPC semantics (first-touch-wins, revoked rejection) are proven by the
 * backend contract suites (supabase/tests/referral_storage_contract.sql,
 * referral_inviter_ref_contract.sql); this file proves the web-side gating
 * and event shapes.
 */

import { describe, expect, mock, test } from "bun:test";
import { attributeReferral } from "@/lib/referral/attribute";

type ClientArg = Parameters<typeof attributeReferral>[0];

interface ClientOpts {
  rpcData?: unknown;
  rpcError?: unknown;
  userId?: string | null;
  inviterRef?: string | null;
  inviterRefError?: unknown;
}

function makeClient(opts: ClientOpts = {}) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const tablesRead: string[] = [];
  const userId = opts.userId === undefined ? "invitee-uuid-1" : opts.userId;
  const inviterRef = opts.inviterRef === undefined ? "abc123def456" : opts.inviterRef;
  const client = {
    rpc: mock(async (fn: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ fn, args });
      if (fn === "referral_inviter_ref") {
        return { data: inviterRef, error: opts.inviterRefError ?? null };
      }
      return { data: opts.rpcData ?? false, error: opts.rpcError ?? null };
    }),
    auth: {
      getUser: mock(async () => ({ data: { user: userId ? { id: userId } : null } })),
    },
    from: mock((table: string) => {
      tablesRead.push(table);
      return {
        insert: (row: Record<string, unknown>) => {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
      };
    }),
  };
  return { client: client as unknown as ClientArg, inserts, rpcCalls, tablesRead };
}

describe("attributeReferral", () => {
  test("valid code → one signup event + one landing event, PII-free shapes", async () => {
    const { client, inserts, rpcCalls, tablesRead } = makeClient({ rpcData: true });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: true, signupWritten: true, landingWritten: true });
    expect(rpcCalls).toEqual([
      { fn: "attribute_referral", args: { p_code: "CODE12345678" } },
      { fn: "referral_inviter_ref", args: {} },
    ]);
    expect(inserts).toHaveLength(2);
    // Only the event inserts touch tables; the old broken
    // referral_attributions.inviter_id read must never come back.
    expect(new Set(tablesRead)).toEqual(new Set(["user_events"]));

    const signup = inserts.find((i) => i.row.event_type === "referral_signup");
    const landing = inserts.find((i) => i.row.event_type === "referral_landing");
    expect(signup).toBeDefined();
    expect(landing).toBeDefined();

    expect(signup!.row.user_id).toBe("invitee-uuid-1");
    expect(signup!.row.event_data).toEqual({
      ref: "CODE12345678",
      inviter_ref: "abc123def456",
      variant: "default",
    });
    expect(landing!.row.user_id).toBe("invitee-uuid-1");
    expect(landing!.row.event_data).toEqual({
      ref: "CODE12345678",
      landing_route: "/food/abc123",
      variant: "default",
    });
    // PII-free: no raw user ids in payloads beyond the invitee's own
    // user_id column.
    const payload = JSON.stringify([signup!.row.event_data, landing!.row.event_data]);
    expect(payload).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/);
  });

  test("replay → RPC false → no second row/event, inviter lookup skipped", async () => {
    const { client, inserts, rpcCalls } = makeClient({ rpcData: false });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: false, signupWritten: false, landingWritten: false });
    expect(rpcCalls).toEqual([{ fn: "attribute_referral", args: { p_code: "CODE12345678" } }]);
    expect(inserts).toHaveLength(0);
  });

  test("revoked/invalid code → RPC false → nothing written", async () => {
    // The backend contract suite proves revoked codes yield false from
    // attribute_referral; the web side must write nothing on false.
    const { client, inserts, rpcCalls } = makeClient({ rpcData: false });
    const out = await attributeReferral(client, "REVOKED00000", "/food/abc123");
    expect(out.attributed).toBe(false);
    expect(inserts).toHaveLength(0);
    expect(rpcCalls).toHaveLength(1);
  });

  test("RPC error → nothing written, never throws", async () => {
    const { client, inserts } = makeClient({ rpcData: null, rpcError: { message: "boom" } });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");
    expect(out.attributed).toBe(false);
    expect(inserts).toHaveLength(0);
  });

  test("no session (user null) → attribution stands, no events attempted", async () => {
    const { client, inserts } = makeClient({ rpcData: true, userId: null });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");
    expect(out.attributed).toBe(true);
    expect(out.signupWritten).toBe(false);
    expect(inserts).toHaveLength(0);
  });

  test("inviter-ref lookup error → attribution + landing stand, no signup", async () => {
    const { client, inserts } = makeClient({
      rpcData: true,
      inviterRef: null,
      inviterRefError: { message: "rpc missing" },
    });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: true, signupWritten: false, landingWritten: true });
    expect(inserts.map((i) => i.row.event_type)).toEqual(["referral_landing"]);
  });

  test("null inviter ref → attribution + landing stand, no signup", async () => {
    const { client, inserts } = makeClient({ rpcData: true, inviterRef: null });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: true, signupWritten: false, landingWritten: true });
    expect(inserts.map((i) => i.row.event_type)).toEqual(["referral_landing"]);
  });

  test("malformed inviter ref → no signup event written", async () => {
    const { client, inserts } = makeClient({ rpcData: true, inviterRef: "not-a-hex-ref" });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: true, signupWritten: false, landingWritten: true });
    expect(inserts.map((i) => i.row.event_type)).toEqual(["referral_landing"]);
  });
});
