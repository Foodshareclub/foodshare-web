/**
 * Referral attribution acceptance tests (card t_40ec8d13).
 *
 * Proves the four acceptance scenarios against the module contract:
 * 1. valid code → exactly one attribution (RPC true) + one referral_signup
 *    event (PII-free inviter_ref) + one referral_landing event;
 * 2. replay → attribute_referral returns false → no second row/event;
 * 3. revoked/invalid code → RPC false → nothing written;
 * 4. pre-session (no exchangeCodeForSession yet) → no insert attempted —
 *    proven at the route level: the attribution call site lives inside the
 *    `!error` branch, so a failed exchange never reaches the RPC.
 *
 * RPC semantics (first-touch-wins, revoked rejection) are proven by the
 * backend contract suite (supabase/tests/referral_storage_contract.sql,
 * t_eb4a5a68); this file proves the web-side gating and event shapes.
 */

import { describe, expect, mock, test } from "bun:test";
import { attributeReferral, sha256hex12 } from "@/lib/referral/attribute";

type ClientArg = Parameters<typeof attributeReferral>[0];

interface ClientOpts {
  rpcData?: unknown;
  rpcError?: unknown;
  userId?: string | null;
  inviterId?: string | null;
}

function makeClient(opts: ClientOpts = {}) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const userId = opts.userId === undefined ? "invitee-uuid-1" : opts.userId;
  const inviterId = opts.inviterId === undefined ? "inviter-uuid-9" : opts.inviterId;
  const client = {
    rpc: mock(async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return { data: opts.rpcData ?? false, error: opts.rpcError ?? null };
    }),
    auth: {
      getUser: mock(async () => ({ data: { user: userId ? { id: userId } : null } })),
    },
    from: mock((table: string) => {
      if (table === "referral_attributions") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: inviterId ? { inviter_id: inviterId } : null }),
            }),
          }),
        };
      }
      return {
        insert: (row: Record<string, unknown>) => {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
      };
    }),
  };
  return { client: client as unknown as ClientArg, inserts, rpcCalls };
}

describe("attributeReferral", () => {
  test("valid code → one signup event + one landing event, PII-free shapes", async () => {
    const { client, inserts, rpcCalls } = makeClient({ rpcData: true });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out.attributed).toBe(true);
    expect(rpcCalls).toEqual([{ fn: "attribute_referral", args: { p_code: "CODE12345678" } }]);
    expect(inserts).toHaveLength(2);

    const signup = inserts.find((i) => i.row.event_type === "referral_signup");
    const landing = inserts.find((i) => i.row.event_type === "referral_landing");
    expect(signup).toBeDefined();
    expect(landing).toBeDefined();

    const expectedInviterRef = await sha256hex12("inviter-uuid-9");
    expect(signup!.row.user_id).toBe("invitee-uuid-1");
    expect(signup!.row.event_data).toEqual({
      ref: "CODE12345678",
      inviter_ref: expectedInviterRef,
      variant: "default",
    });
    expect(landing!.row.user_id).toBe("invitee-uuid-1");
    expect(landing!.row.event_data).toEqual({
      ref: "CODE12345678",
      landing_route: "/food/abc123",
      variant: "default",
    });
    // No raw ids/emails in payloads beyond the invitee's own user_id column.
    const payload = JSON.stringify([signup!.row.event_data, landing!.row.event_data]);
    expect(payload).not.toContain("inviter-uuid-9");
  });

  test("replay → RPC false → no second row/event", async () => {
    const { client, inserts, rpcCalls } = makeClient({ rpcData: false });
    const out = await attributeReferral(client, "CODE12345678", "/food/abc123");

    expect(out).toEqual({ attributed: false, signupWritten: false, landingWritten: false });
    expect(rpcCalls).toHaveLength(1);
    expect(inserts).toHaveLength(0);
  });

  test("revoked/invalid code → RPC false → nothing written", async () => {
    // The backend contract suite proves revoked codes yield false from
    // attribute_referral; the web side must write nothing on false.
    const { client, inserts } = makeClient({ rpcData: false });
    const out = await attributeReferral(client, "REVOKED00000", "/food/abc123");
    expect(out.attributed).toBe(false);
    expect(inserts).toHaveLength(0);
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
});

describe("sha256hex12", () => {
  test("12-hex prefix, stable, distinct", async () => {
    const a = await sha256hex12("inviter-uuid-9");
    const b = await sha256hex12("inviter-uuid-9");
    const c = await sha256hex12("other-uuid");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(a).not.toBe(c);
  });
});
