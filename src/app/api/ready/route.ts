/**
 * Ready API Route
 * Health check endpoint with standardized response type
 */

import type { ApiResponse } from "@/lib/api-types";
import { NextResponse } from "next/server";

type ReadyData = {
  status: string;
  /**
   * The commit the running image was built from.
   *
   * Both values are injected at build time by the CI image build. The
   * public one is inlined by Next.js; the server one is the fallback for a
   * local or non-CI image. `unknown` means neither was set, never that the
   * check passed without a revision.
   */
  revision: string;
};

/**
 * GET /api/ready
 * Simple readiness check endpoint
 */
export async function GET(): Promise<NextResponse<ApiResponse<ReadyData>>> {
  const revision = process.env.NEXT_PUBLIC_SENTRY_RELEASE || process.env.SENTRY_RELEASE || "unknown";

  return NextResponse.json({ success: true, data: { status: "ready", revision } }, { status: 200 });
}
