import { afterEach, describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { DRAFT_KEY } from "@/components/modals/publish-listing/constants";
import { useListingForm } from "@/components/modals/publish-listing/hooks/useListingForm";

describe("useListingForm validation and draft lifecycle", () => {
  afterEach(() => {
    localStorage.clear();
  });

  test("enforces MIN_TITLE_LENGTH = 3 and requires category, description, and imageCount > 0", () => {
    const { result } = renderHook(() => useListingForm({ isOpen: true, initialCategory: "food", imageCount: 1 }));

    expect(result.current.isFormValid).toBe(false);

    act(() => {
      result.current.setTitle("Hi");
      result.current.setDescription("Fresh apples");
      result.current.touchAll();
    });
    expect(result.current.isFormValid).toBe(false);
    expect(result.current.showTitleError).toBe(true);

    act(() => {
      result.current.setTitle("Red");
    });
    expect(result.current.isFormValid).toBe(true);
    expect(result.current.showTitleError).toBe(false);
  });

  test("requires at least one photo before allowing submit", () => {
    const { result } = renderHook(() => useListingForm({ isOpen: true, initialCategory: "food", imageCount: 0 }));

    act(() => {
      result.current.setTitle("Fresh Apples");
      result.current.setDescription("Homegrown apples from Sacramento");
    });

    expect(result.current.isFormValid).toBe(false);
  });

  test("persists and clears drafts cleanly in localStorage", async () => {
    const { result } = renderHook(() => useListingForm({ isOpen: true, initialCategory: "food", imageCount: 1 }));

    act(() => {
      result.current.setTitle("Draft Soup");
      result.current.setDescription("Homemade lentil soup");
    });

    // Draft auto-save is debounced by 1000ms
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });

    const saved = localStorage.getItem(DRAFT_KEY);
    expect(saved).toContain("Draft Soup");
    expect(result.current.hasDraft).toBe(true);

    act(() => {
      result.current.clearDraft();
    });
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(result.current.hasDraft).toBe(false);
  });
});
