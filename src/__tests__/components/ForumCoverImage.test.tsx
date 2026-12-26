import { describe, expect, it } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { ForumCoverImage } from "@/components/forum/ForumCoverImage";

describe("ForumCoverImage", () => {
  const primaryUrl = "https://example.com/primary.jpg";
  const fallbackUrl = "/placeholders/forum-default.jpg";

  it("renders priority LCP covers immediately at full opacity with sync decoding", () => {
    render(<ForumCoverImage primaryUrl={primaryUrl} fallbackUrl={fallbackUrl} alt="Featured post" priority />);

    const img = screen.getByAltText("Featured post");
    expect(img.getAttribute("src")).toBe(primaryUrl);
    expect(img.getAttribute("loading")).toBe("eager");
    expect(img.getAttribute("fetchpriority")).toBe("high");
    expect(img.getAttribute("decoding")).toBe("sync");
    expect(img.className).toContain("opacity-100");
  });

  it("keeps non-priority covers hidden until loaded and falls back on error", () => {
    render(<ForumCoverImage primaryUrl={primaryUrl} fallbackUrl={fallbackUrl} alt="Regular post" />);

    const img = screen.getByAltText("Regular post");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(img.className).toContain("opacity-0");

    fireEvent.error(img);
    expect(img.getAttribute("src")).toBe(fallbackUrl);

    fireEvent.load(img);
    expect(img.className).toContain("opacity-100");
  });

  it("stops showing the loading skeleton even if the fallback image also fails", () => {
    render(<ForumCoverImage primaryUrl={primaryUrl} fallbackUrl={fallbackUrl} alt="Broken post" />);

    const img = screen.getByAltText("Broken post");
    fireEvent.error(img);
    fireEvent.error(img);
    expect(img.className).toContain("opacity-100");
  });
});
