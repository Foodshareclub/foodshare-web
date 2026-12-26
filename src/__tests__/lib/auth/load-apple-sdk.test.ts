import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { APPLE_SIGN_IN_SDK_URL, loadAppleSdk, resetAppleSdkLoaderForTests } from "@/lib/auth/load-apple-sdk";

function mockAppleAuth(): void {
  (window as { AppleID?: unknown }).AppleID = {
    auth: {
      init: () => {},
      signIn: async () => ({ authorization: { code: "", id_token: "" } }),
    },
  };
}

describe("loadAppleSdk", () => {
  const originalAppleID = (globalThis as { window?: { AppleID?: unknown } }).window?.AppleID;
  let appendedScripts: HTMLScriptElement[] = [];
  let appendSpy: ReturnType<typeof spyOn<HTMLHeadElement, "appendChild">>;

  beforeEach(() => {
    resetAppleSdkLoaderForTests();
    appendedScripts = [];
    document.head.querySelectorAll(`script[src="${APPLE_SIGN_IN_SDK_URL}"]`).forEach((el) => el.remove());
    delete (window as { AppleID?: unknown }).AppleID;

    // Intercept appendChild so happy-dom's disabled JS file loader does not
    // synchronously dispatch an error event before the test triggers load/error.
    appendSpy = spyOn(document.head, "appendChild").mockImplementation(<T extends Node>(node: T): T => {
      if (node instanceof HTMLScriptElement) {
        appendedScripts.push(node);
      }
      return node;
    });
  });

  afterEach(() => {
    appendSpy.mockRestore();
    resetAppleSdkLoaderForTests();
    document.head.querySelectorAll(`script[src="${APPLE_SIGN_IN_SDK_URL}"]`).forEach((el) => el.remove());
    if (originalAppleID !== undefined) {
      (window as { AppleID?: unknown }).AppleID = originalAppleID;
    } else {
      delete (window as { AppleID?: unknown }).AppleID;
    }
  });

  it("resolves immediately when window.AppleID.auth is already present", async () => {
    mockAppleAuth();

    await expect(loadAppleSdk()).resolves.toBeUndefined();
    expect(appendedScripts).toHaveLength(0);
  });

  it("deduplicates concurrent loads into a single script tag", async () => {
    const first = loadAppleSdk();
    const second = loadAppleSdk();

    expect(appendedScripts).toHaveLength(1);
    const script = appendedScripts[0];
    expect(script.src).toBe(APPLE_SIGN_IN_SDK_URL);
    expect(script.async).toBe(true);
    expect(script.defer).toBe(true);

    mockAppleAuth();
    script.dispatchEvent(new Event("load"));

    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });

  it("removes the failed script tag and allows retrying on the next call", async () => {
    const failed = loadAppleSdk();
    expect(appendedScripts).toHaveLength(1);

    const firstScript = appendedScripts[0];
    const removeSpy = spyOn(firstScript, "remove");
    firstScript.dispatchEvent(new Event("error"));

    await expect(failed).rejects.toThrow("Failed to load Apple Sign-In SDK");
    expect(removeSpy).toHaveBeenCalledTimes(1);

    const retry = loadAppleSdk();
    expect(appendedScripts).toHaveLength(2);

    mockAppleAuth();
    appendedScripts[1].dispatchEvent(new Event("load"));

    await expect(retry).resolves.toBeUndefined();
  });

  it("rejects if the script loads without exposing window.AppleID.auth", async () => {
    const pending = loadAppleSdk();
    expect(appendedScripts).toHaveLength(1);

    appendedScripts[0].dispatchEvent(new Event("load"));
    await expect(pending).rejects.toThrow("without exposing window.AppleID.auth");
  });
});
