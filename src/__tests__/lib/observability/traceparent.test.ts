/**
 * W3C traceparent grammar tests (t_7e384950).
 *
 * The edge functions only accept W3C-shaped traceparent headers
 * (_shared/context.ts parseTraceparent), so the web must emit spec-valid
 * ids: version "00", 32-lowercase-hex trace id, 16-lowercase-hex span id,
 * two flag hex digits — none all zeros. The helpers live in tracing.ts
 * (landed by t_63ce75a7); these tests pin the grammar the edge parser
 * requires and the propagation the clients attach.
 */

import { describe, expect, test } from "bun:test";
import {
  createTraceContext,
  generateW3CSpanId,
  generateW3CTraceId,
  toTraceparent,
} from "@/lib/observability/tracing";

const TRACEPARENT_RE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

describe("W3C traceparent generation (tracing.ts)", () => {
  test("trace id is 32 lowercase hex and not all zeros", () => {
    for (let i = 0; i < 50; i++) {
      const id = generateW3CTraceId();
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      expect(id).not.toBe("0".repeat(32));
    }
  });

  test("span id is 16 lowercase hex and not all zeros", () => {
    for (let i = 0; i < 50; i++) {
      const id = generateW3CSpanId();
      expect(id).toMatch(/^[0-9a-f]{16}$/);
      expect(id).not.toBe("0".repeat(16));
    }
  });

  test("toTraceparent matches the W3C traceparent grammar", () => {
    for (let i = 0; i < 50; i++) {
      const ctx = createTraceContext();
      const tp = toTraceparent(ctx);
      expect(tp).toMatch(TRACEPARENT_RE);
      expect(toTraceparent({ ...ctx, sampled: false })).toMatch(
        /^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/,
      );
    }
  });

  test("toTraceparent returns null without W3C ids", () => {
    expect(
      toTraceparent({
        traceId: "x",
        spanId: "y",
        sampled: true,
        startTime: 0,
        baggage: {},
      }),
    ).toBeNull();
  });

  test("trace ids are unique across calls", () => {
    const ids = new Set(
      Array.from({ length: 100 }, () => generateW3CTraceId()),
    );
    expect(ids.size).toBe(100);
  });
});
