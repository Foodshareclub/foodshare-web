import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MediaUploadStep } from "@/components/modals/publish-listing/steps/MediaUploadStep";
import type { ImageItem } from "@/components/modals/publish-listing/types";

mock.module("next-intl", () => ({
  useTranslations: () => (key: string, opts?: { defaultMessage?: string }) => opts?.defaultMessage || key,
}));

afterEach(cleanup);

const existing = (id: string, url: string): ImageItem => ({
  id,
  url,
  file: null,
  filePath: "",
  isExisting: true,
});

function renderStep(overrides: Partial<React.ComponentProps<typeof MediaUploadStep>> = {}) {
  const props: React.ComponentProps<typeof MediaUploadStep> = {
    images: [existing("e1", "https://cdn/cover.jpg"), existing("e2", "https://cdn/second.jpg")],
    imageError: null,
    showImageError: false,
    isCompressing: false,
    isDragOver: false,
    draggedImageId: null,
    fileInputRef: { current: null },
    removeImage: () => {},
    onReplaceCover: () => {},
    handleChangeFile: () => {},
    handleDrop: () => {},
    handleDragOver: () => {},
    handleDragLeave: () => {},
    onFileInputClick: () => {},
    handleImageDragStart: () => {},
    handleImageDragOver: () => {},
    handleImageDragEnd: () => {},
    onOpenLightbox: () => {},
    ...overrides,
  };
  return render(<MediaUploadStep {...props} />);
}

describe("MediaUploadStep cover replace control", () => {
  test("only the cover tile renders a replace-cover button", () => {
    renderStep();
    expect(screen.getAllByLabelText("replace_cover")).toHaveLength(1);
  });

  test("no replace button when there are no images", () => {
    renderStep({ images: [] });
    expect(screen.queryByLabelText("replace_cover")).toBeNull();
  });

  test("picking a file on the replace input calls onReplaceCover with it", () => {
    const calls: File[] = [];
    const { container } = renderStep({
      onReplaceCover: (file) => {
        calls.push(file);
      },
    });
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    // First input is the multi-add input; the second is the single-file replace input.
    expect(inputs).toHaveLength(2);
    const file = new File(["x"], "replacement.jpg", { type: "image/jpeg" });
    fireEvent.change(inputs[1], { target: { files: [file] } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe("replacement.jpg");
  });

  test("add tile clicks the shared file input", () => {
    let clicked = false;
    renderStep({ onFileInputClick: () => (clicked = true) });
    fireEvent.click(screen.getByLabelText("add_image"));
    expect(clicked).toBe(true);
  });
});
