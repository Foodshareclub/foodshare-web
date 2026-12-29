import { describe, expect, it, mock } from "bun:test";
import { render, screen } from "@testing-library/react";

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => {
    const translations: Record<string, string> = {
      allergen_milk: "Milk",
      allergen_peanut: "Peanut",
      allergen_sesame: "Sesame",
      may_contain: "May contain",
      ingredients_uncertain: "Uncertain ingredients",
    };
    return translations[key] || key;
  },
}));

import { AllergenBadge } from "@/components/productCard/AllergenBadge";

/**
 * Display side of the allergen leg (t_cbde6ef3): what the card renders for a
 * listing that declares allergens, cross-contact traces, and uncertainty.
 */
describe("AllergenBadge", () => {
  it("renders declared allergens, may-contain traces and the uncertain flag", () => {
    const { container } = render(
      <AllergenBadge allergens={["milk", "peanut"]} mayContain={["sesame"]} ingredientsUncertain />,
    );
    expect(screen.getByText("Milk")).toBeDefined();
    expect(screen.getByText("Peanut")).toBeDefined();
    expect(screen.getByText(/May contain: Sesame/)).toBeDefined();
    expect(screen.getByText("Uncertain ingredients")).toBeDefined();
    expect(container.textContent).not.toContain("allergen-free");
  });

  it("renders nothing when the listing declares nothing (silence, not an allergen-free claim)", () => {
    const { container } = render(<AllergenBadge />);
    expect(container.textContent).toBe("");
  });

  it("drops tokens outside the closed vocabulary", () => {
    const { container } = render(<AllergenBadge allergens={["gluten", "milk"]} />);
    expect(screen.getByText("Milk")).toBeDefined();
    expect(container.textContent).not.toContain("gluten");
  });
});
