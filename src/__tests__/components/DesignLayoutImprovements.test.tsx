import { afterEach, describe, expect, it, mock } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

let mockPathname = "/food";

mock.module("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: mock(),
    replace: mock(),
    refresh: mock(),
    back: mock(),
    forward: mock(),
    prefetch: mock(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

mock.module("@/hooks/useTheme", () => ({
  useTheme: () => ({
    theme: "dark",
    setTheme: mock(),
  }),
}));

let capturedShowCategoryBar: boolean | undefined;

mock.module("@/components/header/navbar/Navbar", () => ({
  default: ({ showCategoryBar }: { showCategoryBar?: boolean }) => {
    capturedShowCategoryBar = showCategoryBar;
    return <div data-testid="navbar-stub" data-show-category-bar={String(showCategoryBar)} />;
  },
}));

const { ThemeToggleInline } = await import("@/components/theme/ThemeToggle");
const { MapStatusOverlay } = await import("@/components/map/MapStatusOverlay");
const { NavbarWrapper } = await import("@/components/header/navbar/NavbarWrapper");

afterEach(() => {
  cleanup();
  capturedShowCategoryBar = undefined;
  mockPathname = "/food";
});

describe("ThemeToggleInline accessibility and target sizing", () => {
  it("renders a labelled group with pressed states and 44px touch targets", () => {
    render(<ThemeToggleInline />);

    const group = screen.getByRole("group", { name: "appearance" });
    expect(group).toBeDefined();

    const light = screen.getByRole("button", { name: "Light" });
    const dark = screen.getByRole("button", { name: "Dark" });
    const auto = screen.getByRole("button", { name: "Auto" });

    expect(light.getAttribute("aria-pressed")).toBe("false");
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(auto.getAttribute("aria-pressed")).toBe("false");

    for (const btn of [light, dark, auto]) {
      expect(btn.className).toContain("min-h-11");
      expect(btn.className).toContain("min-w-11");
    }
  });
});

describe("NavbarWrapper route-aware category bar", () => {
  it("shows the category strip on top-level discovery feeds", () => {
    mockPathname = "/food";
    render(<NavbarWrapper initialUser={null} />);
    expect(capturedShowCategoryBar).toBe(true);

    mockPathname = "/";
    render(<NavbarWrapper initialUser={null} />);
    expect(capturedShowCategoryBar).toBe(true);
  });

  it("hides the category strip on detail and focused workflow routes", () => {
    mockPathname = "/food/4";
    render(<NavbarWrapper initialUser={null} />);
    expect(capturedShowCategoryBar).toBe(false);

    mockPathname = "/new";
    render(<NavbarWrapper initialUser={null} />);
    expect(capturedShowCategoryBar).toBe(false);
  });

  it("omits global navbar on map routes where MapClient owns the header", () => {
    mockPathname = "/map/food";
    const { container } = render(<NavbarWrapper initialUser={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("MapStatusOverlay compact single-line pill", () => {
  it("renders the listing summary and Fit button inside a single-line pill", () => {
    const onFitMarkers = mock();

    render(
      <MapStatusOverlay
        type="food"
        locationsCount={2}
        hasLocations={true}
        hasLoadedOnce={true}
        isFetchingLocations={false}
        loadError={false}
        canReturnToArea={false}
        onRetry={mock()}
        onFitMarkers={onFitMarkers}
        onZoomOutWider={mock()}
        onReturnToArea={mock()}
      />,
    );

    const summary = screen.getByText("2 listings in this area");
    const pill = summary.parentElement;
    expect(pill?.className).toContain("whitespace-nowrap");
    expect(pill?.parentElement?.className).toContain("w-max");

    const fitButton = screen.getByRole("button", { name: "Fit all visible listings in view" });
    fireEvent.click(fitButton);
    expect(onFitMarkers).toHaveBeenCalled();
  });
});
