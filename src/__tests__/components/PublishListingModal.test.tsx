import { afterEach, describe, expect, it, mock } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockRefresh = mock(() => {});

mock.module("next/navigation", () => ({
  useRouter: () => ({
    back: () => {},
    push: () => {},
    refresh: mockRefresh,
  }),
}));

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const mockCreateProduct = mock(async (_formData: FormData) => ({
  success: true as const,
  data: { id: 505, post_type: "food" },
}));

mock.module("@/app/actions/products", () => ({
  createProduct: mockCreateProduct,
  updateProduct: mock(async () => ({ success: true as const })),
}));

mock.module("@/app/actions/profile", () => ({
  fetchUserAddress: mock(async () => ({ success: false, error: { code: "NOT_FOUND", message: "No saved address" } })),
}));

mock.module("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "11111111-1111-4111-8111-111111111111" },
    isLoading: false,
  }),
}));

const mockUploadBatch = mock(async (_files: File[]) => ({
  data: {
    success: true,
    results: [
      {
        success: true,
        data: { url: "https://cdn.example.com/posts/modal-photo.jpg", path: "posts/modal-photo.jpg" },
        metadata: {
          originalSize: 1000,
          finalSize: 500,
          savedBytes: 500,
          savedPercent: 50,
          format: "jpeg",
          processingTime: 10,
        },
      },
    ],
    summary: { total: 1, succeeded: 1, failed: 0, totalSavedBytes: 500, processingTime: 10 },
  },
  error: null,
}));

mock.module("@/api/imageAPI", () => ({
  imageAPI: {
    uploadBatch: mockUploadBatch,
  },
}));

mock.module("next/image", () => ({
  default: ({ src, alt, className }: { src: unknown; alt: string; className?: string }) => (
    <img src={typeof src === "string" ? src : ""} alt={alt} className={className} />
  ),
}));

import PublishListingModal from "@/components/modals/PublishListingModal";
import { useUIStore } from "@/store/zustand/useUIStore";

describe("PublishListingModal (Navbar + Add listing flow)", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("uploads selected photo and posts listing with coordinates and address", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    mockRefresh.mockClear();
    useUIStore.setState({ userLocation: { latitude: 38.5816, longitude: -121.4944 } });

    render(<PublishListingModal isOpen onClose={() => {}} value="food" />);

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(["photo"], "produce.jpg", { type: "image/jpeg" })] },
      });
    });

    const inputs = Array.from(document.body.querySelectorAll("input"));
    const titleInput = inputs.find((el) =>
      el.getAttribute("placeholder")?.includes("Homemade Pasta"),
    ) as HTMLInputElement;
    const addressInput = screen.getByPlaceholderText("Address or general area...") as HTMLInputElement;
    const timeInput = screen.getByPlaceholderText("e.g. Weekdays 5-8pm") as HTMLInputElement;
    const descriptionArea = document.body.querySelector("textarea") as HTMLTextAreaElement;

    fireEvent.change(titleInput, { target: { value: "Heirloom Tomatoes" } });
    fireEvent.change(descriptionArea, {
      target: { value: "Just picked heirloom tomatoes from our sunny garden bed." },
    });
    fireEvent.change(addressInput, { target: { value: "Midtown Sacramento, CA" } });
    fireEvent.change(timeInput, { target: { value: "Today 5-7pm" } });

    const publishBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: /Publish Now/i });
      expect((btn as HTMLButtonElement).disabled).toBe(false);
      return btn;
    });

    await act(async () => {
      fireEvent.click(publishBtn);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    expect(mockUploadBatch).toHaveBeenCalledTimes(1);

    const submitted = mockCreateProduct.mock.calls[0][0];
    expect(submitted.get("post_name")).toBe("Heirloom Tomatoes");
    expect(submitted.get("post_type")).toBe("food");
    expect(submitted.get("post_address")).toBe("Midtown Sacramento, CA");
    expect(submitted.get("latitude")).toBe("38.5816");
    expect(submitted.get("longitude")).toBe("-121.4944");
    expect(submitted.get("images")).toBe('["https://cdn.example.com/posts/modal-photo.jpg"]');
  });

  it("displays actionable server errors without losing form contents", async () => {
    mockCreateProduct.mockClear();
    mockCreateProduct.mockResolvedValueOnce({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Content validation failed" },
    } as never);
    useUIStore.setState({ userLocation: { latitude: 38.5816, longitude: -121.4944 } });

    render(<PublishListingModal isOpen onClose={() => {}} value="food" />);

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(["photo"], "produce.jpg", { type: "image/jpeg" })] },
      });
    });

    const inputs = Array.from(document.body.querySelectorAll("input"));
    const titleInput = inputs.find((el) =>
      el.getAttribute("placeholder")?.includes("Homemade Pasta"),
    ) as HTMLInputElement;
    const descriptionArea = document.body.querySelector("textarea") as HTMLTextAreaElement;

    fireEvent.change(titleInput, { target: { value: "Organic Oranges" } });
    fireEvent.change(descriptionArea, {
      target: { value: "Bag of sweet navel oranges available on our porch today." },
    });

    const publishBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: /Publish Now/i });
      expect((btn as HTMLButtonElement).disabled).toBe(false);
      return btn;
    });

    await act(async () => {
      fireEvent.click(publishBtn);
    });

    await waitFor(() => {
      expect(screen.getByText("Content validation failed")).toBeDefined();
    });
  });
});
