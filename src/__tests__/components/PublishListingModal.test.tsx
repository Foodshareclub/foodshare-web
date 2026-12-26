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
const mockUpdateProduct = mock(async (_id: number, _formData: FormData) => ({
  success: true as const,
}));

mock.module("@/app/actions/products", () => ({
  createProduct: mockCreateProduct,
  updateProduct: mockUpdateProduct,
}));

const mockFetchUserAddress = mock(async () => ({
  success: false,
  error: { code: "NOT_FOUND", message: "No saved address" },
}));

mock.module("@/app/actions/profile", () => ({
  fetchUserAddress: mockFetchUserAddress,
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

  it("pins GPS coordinates via Use my location button when userLocation is absent", async () => {
    mockCreateProduct.mockClear();
    useUIStore.setState({ userLocation: null });

    const originalGeolocation = navigator.geolocation;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({
            coords: { latitude: 38.575, longitude: -121.48 },
          } as GeolocationPosition),
      },
    });

    try {
      render(<PublishListingModal isOpen onClose={() => {}} value="food" />);
      fireEvent.click(screen.getByRole("button", { name: /Use my location/i }));
      expect(screen.getByText("GPS pinned")).toBeDefined();

      const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(fileInput, {
          target: { files: [new File(["photo"], "figs.jpg", { type: "image/jpeg" })] },
        });
      });

      const inputs = Array.from(document.body.querySelectorAll("input"));
      const titleInput = inputs.find((el) =>
        el.getAttribute("placeholder")?.includes("Homemade Pasta"),
      ) as HTMLInputElement;
      const addressInput = screen.getByPlaceholderText("Address or general area...") as HTMLInputElement;
      const descriptionArea = document.body.querySelector("textarea") as HTMLTextAreaElement;

      fireEvent.change(titleInput, { target: { value: "Mission Figs" } });
      fireEvent.change(descriptionArea, {
        target: { value: "Fresh picked purple figs from our backyard tree today." },
      });
      fireEvent.change(addressInput, { target: { value: "Land Park, Sacramento" } });

      const publishBtn = await waitFor(() => {
        const btn = screen.getByRole("button", { name: /Publish Now/i });
        expect((btn as HTMLButtonElement).disabled).toBe(false);
        return btn;
      });

      await act(async () => {
        fireEvent.click(publishBtn);
      });

      await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
      const submitted = mockCreateProduct.mock.calls[0][0];
      expect(submitted.get("latitude")).toBe("38.575");
      expect(submitted.get("longitude")).toBe("-121.48");
    } finally {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: originalGeolocation,
      });
    }
  });

  it("blocks short < 3 character titles and supports updating an existing listing", async () => {
    mockUpdateProduct.mockClear();
    useUIStore.setState({ userLocation: { latitude: 38.58, longitude: -121.49 } });

    render(
      <PublishListingModal
        isOpen
        onClose={() => {}}
        product={
          {
            id: 77,
            post_name: "Hi",
            post_description: "Initial listing description for editing",
            post_type: "food",
            images: ["https://cdn.example.com/posts/existing.jpg"],
            post_stripped_address: "Sacramento, CA",
            version: 4,
          } as never
        }
      />,
    );

    const saveBtn = await waitFor(() => screen.getByRole("button", { name: /Save Changes/i }));
    expect((saveBtn as HTMLButtonElement).disabled).toBe(true);

    const inputs = Array.from(document.body.querySelectorAll("input"));
    const titleInput = inputs.find((el) =>
      el.getAttribute("placeholder")?.includes("Homemade Pasta"),
    ) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Heirloom Apples" } });

    await waitFor(() => {
      expect((screen.getByRole("button", { name: /Save Changes/i }) as HTMLButtonElement).disabled).toBe(false);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));
    });

    await waitFor(() => expect(mockUpdateProduct).toHaveBeenCalledTimes(1));
    expect(mockUpdateProduct.mock.calls[0][0]).toBe(77);
    expect(mockUpdateProduct.mock.calls[0][1].get("version")).toBe("4");
  });

  it("uses saved profile coordinates and normalizes business -> organisation on submit", async () => {
    mockCreateProduct.mockClear();
    useUIStore.setState({ userLocation: null });
    mockFetchUserAddress.mockResolvedValueOnce({
      success: true,
      data: {
        generated_full_address: "915 K St, Sacramento, CA",
        lat: 38.5801,
        long: -121.4952,
      },
    } as never);

    render(<PublishListingModal isOpen onClose={() => {}} value="business" />);

    await waitFor(() => {
      expect(screen.getByText("GPS pinned")).toBeDefined();
    });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(["photo"], "org.jpg", { type: "image/jpeg" })] },
      });
    });

    const inputs = Array.from(document.body.querySelectorAll("input"));
    const titleInput = inputs.find((el) =>
      el.getAttribute("placeholder")?.includes("Neighborhood Food Pantry"),
    ) as HTMLInputElement;
    const descriptionArea = document.body.querySelector("textarea") as HTMLTextAreaElement;

    fireEvent.change(titleInput, { target: { value: "Sac Pantry Co-op" } });
    fireEvent.change(descriptionArea, {
      target: { value: "Daily neighborhood food pantry distribution hub." },
    });

    const publishBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: /Publish Now/i });
      expect((btn as HTMLButtonElement).disabled).toBe(false);
      return btn;
    });

    await act(async () => {
      fireEvent.click(publishBtn);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    const submitted = mockCreateProduct.mock.calls[0][0];
    expect(submitted.get("post_type")).toBe("organisation");
    expect(submitted.get("post_address")).toBe("915 K St, Sacramento, CA");
    expect(submitted.get("latitude")).toBe("38.5801");
    expect(submitted.get("longitude")).toBe("-121.4952");
  });
});
