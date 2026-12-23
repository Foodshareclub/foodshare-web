/* oxlint-disable unicorn/no-thenable -- Supabase query builder mocks must be thenable. */
/**
 * Referral growth funnel tests (t_ad9d7d80).
 *
 * Two layers:
 *  1. aggregateReferralFunnel — pure double-count-safety rules: landing
 *     dedup (distinct user/week), share events never count as landings,
 *     Monday-start week bucketing, per-code grouping, channel mapping,
 *     signups sourced from referral_attributions (not the event mirror).
 *  2. getReferralFunnel — the data layer must query through the ADMIN
 *     client (service role): owner-read RLS cannot aggregate across users.
 *     The server createClient is mocked to throw; any data-path use of it
 *     fails the test.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

// guardAdmin: always-allowed admin. The real guard is exercised by its own
// tests; here it is a pass-through so the data path under test is the
// admin-client query, not the role check.
mock.module("@/lib/data/admin-check", () => ({
  guardAdmin: mock(async () => ({ ok: true as const, adminId: "admin-1" })),
  requireAdmin: mock(async () => "admin-1"),
  checkUserIsAdmin: mock(async () => ({ isAdmin: true, isSuperAdmin: false, roles: ["admin"], userId: "admin-1" })),
  getAdminAuth: mock(async () => ({ isAdmin: true, isSuperAdmin: false, roles: ["admin"], userId: "admin-1" })),
  logAdminAction: mock(async () => {}),
}));

// The server (cookie) client must NOT serve the funnel data: owner-read RLS
// cannot aggregate across users. Any call throws.
mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    throw new Error("createClient must not be used for the referral funnel (admin client required)");
  }),
}));

const mockState = {
  events: [] as Array<Record<string, unknown>>,
  attributions: [] as Array<Record<string, unknown>>,
  codes: [] as Array<Record<string, unknown>>,
  /** Tables the ADMIN client was asked for, in order. */
  adminQueried: [] as string[],
};

const selectChain = (rows: Array<Record<string, unknown>>) => {
  const chain: Record<string, unknown> = {};
  const resolve = (payload: Array<Record<string, unknown>>) => Promise.resolve({ data: payload, error: null });
  chain.select = mock(() => chain);
  chain.in = mock(() => chain);
  chain.gte = mock(() => chain);
  chain.order = mock(() => chain);
  chain.range = mock((from: number, to: number) => resolve(rows.slice(from, to + 1)));
  // Thenable: the builder resolves like a PostgrestResponse.
  (chain as unknown as { then: unknown }).then = (
    onFulfilled: (v: { data: Array<Record<string, unknown>>; error: null }) => unknown,
  ) => onFulfilled({ data: rows, error: null });
  return chain;
};

mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: mock(() => ({
    from: mock((table: string) => {
      mockState.adminQueried.push(table);
      const rows =
        table === "user_events"
          ? mockState.events
          : table === "referral_attributions"
            ? mockState.attributions
            : table === "referral_codes"
              ? mockState.codes
              : [];
      return selectChain(rows);
    }),
  })),
}));

const { aggregateReferralFunnel, getReferralFunnel, referralWeekStart } = await import("@/lib/data/analytics");

const event = (userType: string, userId: string, data: Record<string, unknown>, createdAt: string) => ({
  user_id: userId,
  event_type: userType,
  event_data: data,
  created_at: createdAt,
});

describe("referralWeekStart", () => {
  it("buckets to the Monday-start week", () => {
    // 2026-12-23 is a Wednesday → Monday 2026-12-21.
    expect(referralWeekStart("2026-12-23T12:00:00+00:00")).toBe("2026-12-21");
    // A Monday stays in its own week.
    expect(referralWeekStart("2026-12-21T00:30:00+00:00")).toBe("2026-12-21");
    // A Sunday belongs to the week that started the previous Monday.
    expect(referralWeekStart("2026-12-20T23:59:00+00:00")).toBe("2026-12-14");
  });
});

describe("aggregateReferralFunnel", () => {
  it("dedupes landings to distinct users per week and never counts shares as landings", () => {
    const funnel = aggregateReferralFunnel(
      [
        event(
          "referral_landing",
          "u1",
          { ref: "CODEA", landing_route: "/food", variant: "default" },
          "2026-12-21T09:00:00+00:00",
        ),
        event(
          "referral_landing",
          "u1",
          { ref: "CODEA", landing_route: "/challenge", variant: "default" },
          "2026-12-22T09:00:00+00:00",
        ),
        event(
          "referral_landing",
          "u2",
          { ref: "CODEA", landing_route: "/food", variant: "default" },
          "2026-12-22T10:00:00+00:00",
        ),
        event(
          "share_initiated",
          "u1",
          { target_type: "post", target_id: "p1", channel_hint: "link", variant: "default" },
          "2026-12-21T08:00:00+00:00",
        ),
      ],
      [],
      [],
      90,
    );
    expect(funnel.totals.shares).toBe(1);
    // u1 landed twice in the same week → 1; u2 → 1. Total 2.
    expect(funnel.totals.landings).toBe(2);
    expect(funnel.weeks).toHaveLength(1);
    expect(funnel.weeks[0]).toMatchObject({ week: "2026-12-21", shares: 1, landings: 2 });
  });

  it("counts signups from attributions, not the event mirror", () => {
    const funnel = aggregateReferralFunnel(
      [
        // A referral_signup event must not drive the signup count…
        event(
          "referral_signup",
          "i1",
          { ref: "CODEA", inviter_ref: "abc123def456", variant: "default" },
          "2026-12-21T12:00:00+00:00",
        ),
      ],
      // …the attribution row does (and an invitee counted once even if the
      // event stream replayed it).
      [{ code: "CODEA", invitee_id: "i1", attributed_at: "2026-12-21T12:00:00+00:00" }],
      [],
      90,
    );
    expect(funnel.totals.signups).toBe(1);
    expect(funnel.weeks[0].signups).toBe(1);
  });

  it("splits weeks on the Monday boundary", () => {
    const funnel = aggregateReferralFunnel(
      [
        event(
          "referral_landing",
          "u1",
          { ref: "CODEA", landing_route: "/food", variant: "default" },
          "2026-12-20T23:00:00+00:00",
        ),
        event(
          "referral_landing",
          "u2",
          { ref: "CODEA", landing_route: "/food", variant: "default" },
          "2026-12-21T01:00:00+00:00",
        ),
      ],
      [],
      [],
      90,
    );
    expect(funnel.weeks.map((w) => w.week)).toEqual(["2026-12-14", "2026-12-21"]);
    expect(funnel.weeks[0].landings).toBe(1);
    expect(funnel.weeks[1].landings).toBe(1);
  });

  it("groups per ref code and maps channels from the right keys", () => {
    const funnel = aggregateReferralFunnel(
      [
        event(
          "share_initiated",
          "u1",
          { target_type: "post", target_id: "p1", channel_hint: "clipboard", variant: "default", ref: "CODEA" },
          "2026-12-21T08:00:00+00:00",
        ),
        event(
          "share_initiated",
          "u2",
          { target_type: "post", target_id: "p2", channel_hint: "native", variant: "default", ref: "CODEA" },
          "2026-12-21T09:00:00+00:00",
        ),
        event(
          "share_completed",
          "u1",
          { target_type: "post", target_id: "p1", channel: "twitter", variant: "default", ref: "CODEA" },
          "2026-12-21T08:01:00+00:00",
        ),
        event(
          "referral_landing",
          "u3",
          { ref: "CODEB", landing_route: "/food", variant: "default" },
          "2026-12-21T10:00:00+00:00",
        ),
      ],
      [{ code: "CODEA", invitee_id: "i1", attributed_at: "2026-12-22T10:00:00+00:00" }],
      [{ code: "CODEA", created_at: "2026-12-20T00:00:00+00:00" }],
      90,
    );
    const codeA = funnel.codes.find((c) => c.code === "CODEA");
    expect(codeA).toMatchObject({ shares: 2, landings: 0, signups: 1 });
    const codeB = funnel.codes.find((c) => c.code === "CODEB");
    expect(codeB).toMatchObject({ shares: 0, landings: 1, signups: 0 });
    // Codes with no activity still appear (minted in window).
    expect(funnel.codes.some((c) => c.code === "CODEA")).toBe(true);
    expect(funnel.totals.codesMinted).toBe(1);
    // channel_hint drives initiated; channel drives completed.
    const clipboard = funnel.channels.find((c) => c.channel === "clipboard");
    expect(clipboard).toMatchObject({ initiated: 1, completed: 0 });
    const twitter = funnel.channels.find((c) => c.channel === "twitter");
    expect(twitter).toMatchObject({ initiated: 0, completed: 1 });
  });

  it("orders weeks ascending and codes by signups then landings", () => {
    const funnel = aggregateReferralFunnel(
      [
        event(
          "referral_landing",
          "u9",
          { ref: "ZZZ", landing_route: "/food", variant: "default" },
          "2026-12-28T10:00:00+00:00",
        ),
        event(
          "referral_landing",
          "u8",
          { ref: "AAA", landing_route: "/food", variant: "default" },
          "2026-12-21T10:00:00+00:00",
        ),
      ],
      [
        { code: "AAA", invitee_id: "i1", attributed_at: "2026-12-22T10:00:00+00:00" },
        { code: "ZZZ", invitee_id: "i2", attributed_at: "2026-12-29T10:00:00+00:00" },
        { code: "ZZZ", invitee_id: "i3", attributed_at: "2026-12-29T11:00:00+00:00" },
      ],
      [],
      90,
    );
    expect(funnel.weeks.map((w) => w.week)).toEqual(["2026-12-21", "2026-12-28"]);
    expect(funnel.codes.map((c) => c.code)).toEqual(["ZZZ", "AAA"]);
  });
});

describe("getReferralFunnel", () => {
  beforeEach(() => {
    mockState.adminQueried = [];
    mockState.events = [
      {
        user_id: "u1",
        event_type: "share_initiated",
        event_data: { channel_hint: "link", ref: "CODEA", variant: "default" },
        created_at: "2026-12-21T08:00:00+00:00",
      },
      {
        user_id: "u2",
        event_type: "referral_landing",
        event_data: { ref: "CODEA", landing_route: "/food", variant: "default" },
        created_at: "2026-12-21T09:00:00+00:00",
      },
      {
        user_id: "u2",
        event_type: "referral_landing",
        event_data: { ref: "CODEA", landing_route: "/food", variant: "default" },
        created_at: "2026-12-22T09:00:00+00:00",
      },
    ];
    mockState.attributions = [{ code: "CODEA", invitee_id: "i1", attributed_at: "2026-12-22T10:00:00+00:00" }];
    mockState.codes = [{ code: "CODEA", created_at: "2026-12-20T00:00:00+00:00" }];
  });

  it("queries through the admin client and returns the aggregated funnel", async () => {
    const result = await getReferralFunnel(90);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.totals).toMatchObject({ shares: 1, landings: 1, signups: 1, codesMinted: 1 });
    // The three joins happened through the ADMIN mock — the acceptance
    // gate: admin client, not createClient.
    expect(mockState.adminQueried).toEqual(["user_events", "referral_attributions", "referral_codes"]);
  });

  it("returns an empty funnel shape when the window holds nothing", async () => {
    mockState.events = [];
    mockState.attributions = [];
    mockState.codes = [];
    const result = await getReferralFunnel(30);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.totals).toMatchObject({ shares: 0, landings: 0, signups: 0, codesMinted: 0 });
    expect(result.data.weeks).toEqual([]);
    expect(result.data.windowDays).toBe(30);
  });
});
