import { expect, test } from "@playwright/test";

import { collectPageErrors, isDeviceLostError } from "./utils/test-helpers";

const DEVICE_LOST_MESSAGE = "The GPU device was lost (destroyed): Device was destroyed.";

test.describe("GPU device-lost page-error filter", () => {
  test("ignores device-lost teardown noise and keeps a real page error", async ({ page }) => {
    // Count every raw pageerror too, so the assertions below prove the event
    // reached the pipeline and the policy filtered it, not that nothing fired.
    const rawMessages: string[] = [];
    page.on("pageerror", (error) => rawMessages.push(error.message));

    // Use the same collector as the map and GPU gates, so this proves the
    // production filter rather than a second copy of its logic.
    const errors = collectPageErrors(page);
    await page.goto("/api/ready");

    // Reproduce the failure that broke the map gate: an uncaught device-lost
    // error from a timer, which reaches the page's real pageerror pipeline.
    await page.evaluate((message) => {
      setTimeout(() => {
        throw new Error(message);
      }, 0);
    }, DEVICE_LOST_MESSAGE);
    await page.waitForTimeout(250);
    expect(rawMessages).toEqual([DEVICE_LOST_MESSAGE]);
    expect(errors).toEqual([]);

    // A normal uncaught error must still fail the gate.
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("real map runtime failure");
      }, 0);
    });
    await page.waitForTimeout(250);
    expect(rawMessages).toEqual([DEVICE_LOST_MESSAGE, "real map runtime failure"]);
    expect(errors).toEqual(["real map runtime failure"]);
  });

  test("recognises every device-lost signature and nothing else", () => {
    expect(isDeviceLostError(DEVICE_LOST_MESSAGE)).toBe(true);
    expect(isDeviceLostError("OperationError: A valid external Instance reference no longer exists.")).toBe(true);
    expect(isDeviceLostError("ValidationError: requestAdapter() returned null")).toBe(true);
    expect(isDeviceLostError("TypeError: Cannot read properties of undefined (reading 'map')")).toBe(false);
    expect(isDeviceLostError("Error: hydration failed")).toBe(false);
  });
});
