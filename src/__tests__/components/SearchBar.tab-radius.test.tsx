import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { useUIStore } from "@/store/zustand/useUIStore";

let mockParams = new URLSearchParams();
const mockPush = mock();

mock.module("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mock(),
    refresh: mock(),
    back: mock(),
    forward: mock(),
    prefetch: mock(),
  }),
  useSearchParams: () => mockParams,
  usePathname: () => "/food",
  redirect: mock(),
  notFound: mock(),
}));

const translations = Object.assign((key: string) => key, { has: () => false });

mock.module("next-intl", () => ({
  useTranslations: () => translations,
  useLocale: () => "en",
}));

mock.module("@/hooks/useSearchSuggestions", () => ({
  useSearchSuggestions: () => ({
    searchTerm: "",
    setSearchTerm: mock(),
    suggestions: [],
    isLoading: false,
    recentSearches: [],
    handleSearch: mock(),
    removeFromHistory: mock(),
    clearHistory: mock(),
  }),
}));

mock.module("@/components/header/navbar/search/SearchBarTrigger", () => ({
  SearchBarTrigger: ({ selectedDistance }: { selectedDistance: string }) => (
    <span data-testid="selected-distance">{selectedDistance}</span>
  ),
}));

const { default: SearchBar } = await import("@/components/header/navbar/SearchBar");

beforeEach(() => {
  mockParams = new URLSearchParams();
  useUIStore.setState({ tabSearch: null, userLocation: null });
});

afterEach(() => {
  cleanup();
  useUIStore.setState({ tabSearch: null, userLocation: null });
});

describe("SearchBar tab radius", () => {
  test("keeps the distance section unselected when the tab is using the US 40-mile default", () => {
    useUIStore.setState({ tabSearch: { radiusMeters: 64374, country: "US" } });

    render(<SearchBar onSearchClick={mock()} />);

    expect(screen.getByTestId("selected-distance").textContent).toBe("");
    expect(screen.queryByText("40 miles")).toBeNull();
  });

  test("keeps the distance section unselected when the tab is using the metric 40 km default", () => {
    useUIStore.setState({ tabSearch: { radiusMeters: 40000, country: "DE" } });

    render(<SearchBar onSearchClick={mock()} />);

    expect(screen.getByTestId("selected-distance").textContent).toBe("");
    expect(screen.queryByText("40 km")).toBeNull();
  });

  test("shows an explicit URL radius with the tab's unit", () => {
    mockParams = new URLSearchParams("radius=25000");
    useUIStore.setState({ tabSearch: { radiusMeters: 64374, country: "DE" } });

    render(<SearchBar onSearchClick={mock()} />);

    expect(screen.getByTestId("selected-distance").textContent).toBe("25 km");
  });

  test("does not reduce a 100 km explicit radius to 50 km", () => {
    mockParams = new URLSearchParams("radius=100000");
    useUIStore.setState({ tabSearch: { radiusMeters: 64374, country: "DE" } });

    render(<SearchBar onSearchClick={mock()} />);

    expect(screen.getByTestId("selected-distance").textContent).toBe("100 km");
  });

  test("shows any distance only when explicitly requested in the URL", () => {
    mockParams = new URLSearchParams("distance=any");
    useUIStore.setState({ tabSearch: { radiusMeters: 40000, country: "DE" } });

    render(<SearchBar onSearchClick={mock()} />);

    expect(screen.getByTestId("selected-distance").textContent).toBe("search_filters.any_distance");
  });
});
