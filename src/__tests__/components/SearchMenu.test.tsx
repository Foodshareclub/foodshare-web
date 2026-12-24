import { describe, expect, it, mock } from "bun:test";
import { cleanup, render } from "@testing-library/react";

const addControl = mock(() => {});
const removeControl = mock(() => {});
const capturedControls: Array<Record<string, unknown>> = [];

mock.module("react-leaflet", () => ({
  useMap: () => ({
    _controlCorners: { topleft: document.createElement("div") },
    addControl,
    removeControl,
  }),
}));

mock.module("leaflet-geosearch", () => ({
  OpenStreetMapProvider: class {
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
    }
  },
  GeoSearchControl: class MockGeoSearchControl {
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      capturedControls.push(options);
    }
  },
}));

mock.module("leaflet-geosearch/dist/geosearch.css", () => ({}));

mock.module("leaflet", () => ({
  Icon: class {
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
    }
  },
}));

const { SearchMenu } = await import("@/components/leaflet/SearchMenu");

describe("SearchMenu (leaflet-geosearch v5 integration)", () => {
  it("mounts GeoSearchControl with autoComplete disabled for public Nominatim and cleans up on unmount", () => {
    const { unmount } = render(<SearchMenu />);

    expect(addControl).toHaveBeenCalledTimes(1);
    expect(capturedControls).toHaveLength(1);
    expect(capturedControls[0].autoComplete).toBe(false);
    expect(capturedControls[0].notFoundMessage).toBe("Sorry, that address could not be found.");

    unmount();
    cleanup();
    expect(removeControl).toHaveBeenCalledTimes(1);
  });
});
