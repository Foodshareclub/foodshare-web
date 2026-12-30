import { describe, expect, it, mock } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockBack = mock(() => {});
const mockPush = mock(() => {});
const mockRefresh = mock(() => {});

mock.module("next/navigation", () => ({
  useRouter: () => ({
    back: mockBack,
    push: mockPush,
    refresh: mockRefresh,
  }),
}));

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => {
    const translations: Record<string, string> = {
      category: "Category",
      item_name: "Item Name",
      description: "Description",
      address: "Address",
      cancel: "Cancel",
      create_listing: "Create Listing",
      creating: "Creating...",
      upload_photos: "Upload Photos",
      food: "Food",
      things: "Non-Food",
      volunteer: "Volunteer / Skill",
      transportation: "Transportation",
      available_hours: "Available Hours",
      safety_attestation_checkbox:
        "I confirm this food was stored and handled safely, and was not unsafe when handed over.",
      safety_attestation_guidance: "Good Samaritan food donation laws protect donors who share food in good faith.",
      safety_attestation_required: "Please confirm the food safety attestation before you post.",
      title: "Title",
    };
    return translations[key] || key;
  },
}));

const mockCreateProduct = mock(async (_formData: FormData) => ({
  success: true as const,
  data: { id: 101, post_type: "food" },
}));

const mockFetchUserAddress = mock(async () => ({
  success: false,
  error: { code: "NOT_FOUND", message: "No saved address" },
}));

mock.module("@/app/actions/profile", () => ({
  fetchUserAddress: mockFetchUserAddress,
}));

mock.module("@/app/actions/products", () => ({
  createProduct: mockCreateProduct,
}));

mock.module("@/app/actions/ai-draft", () => ({
  generateListingDraft: mock(() => Promise.resolve({ success: true, draft: {} })),
}));

const mockUploadBatch = mock(async (_files: File[]) => ({
  data: {
    success: true,
    results: [
      {
        success: true,
        data: { url: "https://cdn.example.com/posts/fresh-apples.jpg", path: "posts/fresh-apples.jpg" },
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
    uploadImage: mock(() => Promise.resolve("https://example.com/uploaded.jpg")),
    uploadBatch: mockUploadBatch,
  },
}));

mock.module("next/image", () => ({
  default: ({ src, alt, className }: { src: unknown; alt: string; className?: string }) => (
    <img src={typeof src === "string" ? src : ""} alt={alt} className={className} />
  ),
}));

import { NewProductForm } from "@/app/food/new/NewProductForm";
import { MAX_IMAGES, POST_TYPE_OPTIONS } from "@/app/food/new/components/types";
import { useUIStore } from "@/store/zustand/useUIStore";

describe("NewProductForm - Airbnb Host Creation Form", () => {
  it("renders elevated host creation form with header and pill back button", () => {
    render(<NewProductForm userId="test-user-id" initialType="food" />);

    const backButton = screen.getByRole("button", { name: /Back/i });
    expect(backButton).toBeDefined();
    expect(backButton.className).toContain("rounded-full");

    expect(screen.getByText("Create New Listing")).toBeDefined();
    expect(screen.getByText("Share food items or services with your community")).toBeDefined();

    const submitBtn = screen.getByRole("button", { name: "Create Listing" });
    expect(submitBtn).toBeDefined();
    expect(submitBtn.className).toContain("bg-brand");
  });

  it("calls router.back when clicking back button", () => {
    mockBack.mockClear();
    render(<NewProductForm userId="test-user-id" initialType="food" />);

    const backButton = screen.getByRole("button", { name: /Back/i });
    fireEvent.click(backButton);
    expect(mockBack).toHaveBeenCalled();
  });

  it("renders volunteer host form when initialType is volunteer", () => {
    render(<NewProductForm userId="test-user-id" initialType="volunteer" />);

    expect(screen.getByText("Become a Volunteer")).toBeDefined();
    expect(screen.getByText("Join our community of food heroes making a difference")).toBeDefined();

    const volunteerSubmit = screen.getByRole("button", { name: "Submit My Volunteer Application" });
    expect(volunteerSubmit).toBeDefined();
    expect(volunteerSubmit.className).toContain("bg-brand");
  });

  it("posts a standard food listing with uploaded image URL and stored coordinates", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    mockPush.mockClear();
    useUIStore.setState({ userLocation: { latitude: 38.5816, longitude: -121.4944 } });

    const { container } = render(<NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="food" />);

    const fileInput = container.querySelector("#image-upload") as HTMLInputElement;
    const file = new File(["img"], "apples.jpg", { type: "image/jpeg" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Fresh Organic Apples" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Crisp red apples harvested this morning from our backyard tree." },
    });
    fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
      target: { value: "Weekdays 5-7 PM" },
    });
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });

    fireEvent.click(container.querySelector("#safety_attestation") as HTMLElement);
    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    expect(mockUploadBatch).toHaveBeenCalledTimes(1);

    const submitted = mockCreateProduct.mock.calls[0][0];
    expect(submitted.get("post_type")).toBe("food");
    expect(submitted.get("latitude")).toBe("38.5816");
    expect(submitted.get("longitude")).toBe("-121.4944");
    expect(submitted.get("images")).toBe('["https://cdn.example.com/posts/fresh-apples.jpg"]');
    expect(mockPush).toHaveBeenCalledWith("/food");
  });

  it("posts a volunteer application without images without invoking imageAPI.uploadBatch", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    mockPush.mockClear();
    mockCreateProduct.mockResolvedValueOnce({
      success: true,
      data: { id: 202, post_type: "volunteer" },
    });

    const { container } = render(
      <NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="volunteer" />,
    );

    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Alex Rivera - Food Runner" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Happy to help deliver pantry surplus around Sacramento twice a week." },
    });
    fireEvent.click(container.querySelector("#weekdays") as HTMLElement);
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });

    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    expect(mockUploadBatch).not.toHaveBeenCalled();
    expect(mockCreateProduct.mock.calls[0][0].get("images")).toBe("[]");
    expect(mockPush).toHaveBeenCalledWith("/volunteer?submitted=true");
  });

  it("normalizes legacy business initialType to organisation and surfaces real server errors", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    mockCreateProduct.mockResolvedValueOnce({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Location coordinates are required" },
    } as never);

    const { container } = render(
      <NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="business" />,
    );

    const fileInput = container.querySelector("#image-upload") as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["img"], "pantry.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Neighborhood Co-op" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Community food redistribution hub open every Saturday morning." },
    });
    fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
      target: { value: "Saturdays 9-12" },
    });
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });

    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    expect(mockCreateProduct.mock.calls[0][0].get("post_type")).toBe("organisation");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Location coordinates are required");
  });

  it("uses organisation (not legacy business) and aligns MAX_IMAGES = 3 with backend", () => {
    expect(MAX_IMAGES).toBe(3);
    const values = POST_TYPE_OPTIONS.map((o) => o.value);
    expect(values).toContain("organisation");
    expect(values).not.toContain("business");
  });

  it("pins device GPS coordinates via Use my location button and submits them", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    useUIStore.setState({ userLocation: null });

    const originalGeolocation = navigator.geolocation;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: PositionCallback) =>
          success({
            coords: { latitude: 37.7749, longitude: -122.4194 },
          } as GeolocationPosition),
      },
    });

    try {
      const { container } = render(<NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="food" />);
      fireEvent.click(screen.getByRole("button", { name: /Use my location/i }));
      expect(screen.getByText("GPS pinned")).toBeDefined();

      fireEvent.change(container.querySelector("#image-upload") as HTMLInputElement, {
        target: { files: [new File(["img"], "bread.jpg", { type: "image/jpeg" })] },
      });
      fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
        target: { value: "Sourdough Loaf" },
      });
      fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
        target: { value: "Freshly baked country sourdough loaf ready for pickup today." },
      });
      fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
        target: { value: "Today 4-6 PM" },
      });
      fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
        target: { value: "San Francisco, CA" },
      });
      fireEvent.change(container.querySelector("#prepared_at") as HTMLInputElement, {
        target: { value: "2026-12-19" },
      });
      fireEvent.change(container.querySelector("#use_by") as HTMLInputElement, {
        target: { value: "2026-12-21" },
      });
      fireEvent.change(container.querySelector("#storage_instructions") as HTMLTextAreaElement, {
        target: { value: "Keep in paper bag at room temperature." },
      });

      fireEvent.click(container.querySelector("#safety_attestation") as HTMLElement);

      await act(async () => {
        fireEvent.submit(container.querySelector("form") as HTMLFormElement);
      });

      await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
      const submitted = mockCreateProduct.mock.calls[0][0];
      expect(submitted.get("latitude")).toBe("37.7749");
      expect(submitted.get("longitude")).toBe("-122.4194");
      expect(submitted.get("prepared_at")).toBe("2026-12-19");
      expect(submitted.get("use_by")).toBe("2026-12-21");
      expect(submitted.get("storage_instructions")).toBe("Keep in paper bag at room temperature.");
    } finally {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: originalGeolocation,
      });
    }
  });

  it("rejects selecting more than 3 photos and invalid file types", () => {
    const { container } = render(<NewProductForm userId="test-user-id" initialType="food" />);
    const fileInput = container.querySelector("#image-upload") as HTMLInputElement;

    const fourFiles = [1, 2, 3, 4].map((i) => new File(["x"], `p${i}.jpg`, { type: "image/jpeg" }));
    fireEvent.change(fileInput, { target: { files: fourFiles } });
    expect(screen.getByRole("alert").textContent).toContain("You can only upload up to 3 images");

    const badFile = new File(["pdf"], "doc.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(screen.getByRole("alert").textContent).toContain("Invalid file type");
  });

  it("serializes selected volunteer skills into condition on volunteer submit", async () => {
    mockCreateProduct.mockClear();
    mockCreateProduct.mockResolvedValueOnce({
      success: true,
      data: { id: 303, post_type: "volunteer" },
    });

    const { container } = render(
      <NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="volunteer" />,
    );

    fireEvent.click(container.querySelector("#driving") as HTMLElement);
    fireEvent.click(container.querySelector("#cooking") as HTMLElement);
    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Sam Lee - Community Driver" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Available to help pick up and distribute neighborhood food donations." },
    });
    fireEvent.click(container.querySelector("#weekends") as HTMLElement);
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });

    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    expect(mockCreateProduct.mock.calls[0][0].get("condition")).toBe("Driving/Delivery,Cooking");
  });

  it("prefills saved profile address and coordinates when browser geolocation is unset", async () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    useUIStore.setState({ userLocation: null });
    mockFetchUserAddress.mockResolvedValueOnce({
      success: true,
      data: {
        generated_full_address: "420 Capitol Mall, Sacramento, CA",
        lat: 38.579,
        long: -121.503,
      },
    } as never);

    const { container } = render(<NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="food" />);

    await waitFor(() => {
      expect((container.querySelector("#post_address") as HTMLInputElement).value).toBe(
        "420 Capitol Mall, Sacramento, CA",
      );
      expect(screen.getByText("GPS pinned")).toBeDefined();
    });

    fireEvent.change(container.querySelector("#image-upload") as HTMLInputElement, {
      target: { files: [new File(["img"], "bread.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Artisan Focaccia" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Warm rosemary focaccia baked fresh this afternoon." },
    });
    fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
      target: { value: "Today 3-6 PM" },
    });

    fireEvent.click(container.querySelector("#safety_attestation") as HTMLElement);
    await act(async () => {
      fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    });

    await waitFor(() => expect(mockCreateProduct).toHaveBeenCalledTimes(1));
    const submitted = mockCreateProduct.mock.calls[0][0];
    expect(submitted.get("post_address")).toBe("420 Capitol Mall, Sacramento, CA");
    expect(submitted.get("latitude")).toBe("38.579");
    expect(submitted.get("longitude")).toBe("-121.503");
  });

  it("blocks overlong titles and descriptions (>100 / >500 chars) inline before submitting", async () => {
    mockCreateProduct.mockClear();
    const { container } = render(<NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="food" />);

    fireEvent.change(container.querySelector("#image-upload") as HTMLInputElement, {
      target: { files: [new File(["img"], "item.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "A".repeat(101) },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Fresh item with plenty of description text for validation." },
    });
    fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
      target: { value: "Today 2-4 PM" },
    });
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(screen.getByRole("alert").textContent).toContain("Title cannot exceed 100 characters");
    expect(mockCreateProduct).not.toHaveBeenCalled();

    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Valid Apples" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "D".repeat(501) },
    });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(screen.getByRole("alert").textContent).toContain("Description cannot exceed 500 characters");
    expect(mockCreateProduct).not.toHaveBeenCalled();
  });

  it("blocks invalid food-safety date order (use_by < prepared_at) client-side before uploading", () => {
    mockCreateProduct.mockClear();
    mockUploadBatch.mockClear();
    const { container } = render(<NewProductForm userId="11111111-1111-4111-8111-111111111111" initialType="food" />);

    fireEvent.change(container.querySelector("#image-upload") as HTMLInputElement, {
      target: { files: [new File(["img"], "stew.jpg", { type: "image/jpeg" })] },
    });
    fireEvent.change(container.querySelector("#post_name") as HTMLInputElement, {
      target: { value: "Lentil Stew" },
    });
    fireEvent.change(container.querySelector("#post_description") as HTMLTextAreaElement, {
      target: { value: "Fresh homemade lentil stew portioned into glass jars." },
    });
    fireEvent.change(container.querySelector("#available_hours") as HTMLInputElement, {
      target: { value: "Today 5-7 PM" },
    });
    fireEvent.change(container.querySelector("#post_address") as HTMLInputElement, {
      target: { value: "Sacramento, CA" },
    });
    fireEvent.change(container.querySelector("#prepared_at") as HTMLInputElement, {
      target: { value: "2026-12-20" },
    });
    fireEvent.change(container.querySelector("#use_by") as HTMLInputElement, {
      target: { value: "2026-12-18" },
    });

    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(screen.getByRole("alert").textContent).toContain("Use-by date cannot be earlier than the prepared date");
    expect(mockUploadBatch).not.toHaveBeenCalled();
    expect(mockCreateProduct).not.toHaveBeenCalled();
  });
});

describe("Good Samaritan safety attestation (t_27ad8d44)", () => {
  it("requires attestation for food handover types only", async () => {
    const { requiresSafetyAttestation } = await import("@/app/food/new/components/types");
    for (const t of ["food", "fridge", "foodbank", "vegan"]) {
      expect(requiresSafetyAttestation(t)).toBe(true);
    }
    for (const t of ["thing", "borrow", "wanted", "business", "volunteer", "challenge", "zerowaste"]) {
      expect(requiresSafetyAttestation(t)).toBe(false);
    }
  });

  it("renders the attestation checkbox + guidance on food listings", () => {
    render(<NewProductForm userId="test-user-id" initialType="food" />);

    expect(screen.getByRole("checkbox")).toBeDefined();
    expect(screen.getByText(/not unsafe when handed over/)).toBeDefined();
    expect(screen.getByText(/Good Samaritan food donation laws/)).toBeDefined();
  });

  it("does not render the attestation on non-food handover listings", () => {
    render(<NewProductForm userId="test-user-id" initialType="thing" />);
    expect(screen.queryByText(/not unsafe when handed over/)).toBeNull();
    expect(screen.queryByText(/Good Samaritan food donation laws/)).toBeNull();
  });

  it("does not render the attestation on volunteer applications", () => {
    // The volunteer form has its own checkboxes (skill selection) — the
    // absence test keys on the attestation copy, not on checkbox role.
    render(<NewProductForm userId="test-user-id" initialType="volunteer" />);
    expect(screen.queryByText(/not unsafe when handed over/)).toBeNull();
    expect(screen.queryByText(/Good Samaritan food donation laws/)).toBeNull();
  });
});
