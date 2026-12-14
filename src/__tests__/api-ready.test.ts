import { afterEach, describe, expect, test } from "bun:test";

import { GET } from "@/app/api/ready/route";

const originalRevision = process.env.NEXT_PUBLIC_SENTRY_RELEASE;
const originalServerRevision = process.env.SENTRY_RELEASE;

afterEach(() => {
  if (originalRevision === undefined) {
    delete process.env.NEXT_PUBLIC_SENTRY_RELEASE;
  } else {
    process.env.NEXT_PUBLIC_SENTRY_RELEASE = originalRevision;
  }
  if (originalServerRevision === undefined) {
    delete process.env.SENTRY_RELEASE;
  } else {
    process.env.SENTRY_RELEASE = originalServerRevision;
  }
});

describe("GET /api/ready", () => {
  test("reports the deployed revision and ready status", async () => {
    process.env.NEXT_PUBLIC_SENTRY_RELEASE = "a".repeat(40);
    delete process.env.SENTRY_RELEASE;

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { status: "ready", revision: "a".repeat(40) },
    });
  });

  test("falls back to the server revision", async () => {
    delete process.env.NEXT_PUBLIC_SENTRY_RELEASE;
    process.env.SENTRY_RELEASE = "b".repeat(40);

    const response = await GET();
    const body = await response.json();

    expect(body).toEqual({
      success: true,
      data: { status: "ready", revision: "b".repeat(40) },
    });
  });
});
