/**
 * OfflineIndicator — the device-network leg of the graceful degradation
 * contract (docs/04-deployment/GRACEFUL_DEGRADATION.md).
 *
 * The indicator reflects the device's own network state and nothing else:
 * it shows on the browser `offline` event and hides on `online`. It must
 * never claim the estate is up or down — that is the MaintenanceBanner's
 * job, fed by /api/health.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { OfflineIndicator } from "@/components/ui/offline-indicator";
import { mockOnlineStatus } from "@/lib/testing/test-utils";

const originalOnLine = Object.getOwnPropertyDescriptor(navigator, "onLine");

afterEach(() => {
  cleanup();
  if (originalOnLine) {
    Object.defineProperty(navigator, "onLine", originalOnLine);
  }
});

describe("OfflineIndicator", () => {
  it("is hidden while the device is online", () => {
    mockOnlineStatus(true);
    render(<OfflineIndicator />);
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  it("appears on the offline event and hides on the online event", () => {
    const status = mockOnlineStatus(true);
    render(<OfflineIndicator />);
    expect(screen.queryByText(/offline/i)).toBeNull();

    act(() => status.setOffline());
    expect(screen.getByText(/offline/i)).toBeTruthy();

    act(() => status.setOnline());
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  it("starts visible when the device is already offline at mount", () => {
    mockOnlineStatus(false);
    render(<OfflineIndicator />);
    expect(screen.getByText(/offline/i)).toBeTruthy();
  });
});
