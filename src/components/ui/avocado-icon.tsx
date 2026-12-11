import { createLucideIcon } from "lucide-react";

/**
 * Custom Lucide-matched halved avocado icon for the primary Food category.
 * Matches Lucide's 24x24 grid, 2px default stroke, and round caps/joins.
 */
export const AvocadoIcon = createLucideIcon("Avocado", [
  ["path", { d: "M12 2v2", key: "stem" }],
  [
    "path",
    {
      d: "M12 4c-2 0-3.3 1.4-4 3.6-.5 1.8-2.5 4.1-2.5 7.1a6.5 6.5 0 0 0 13 0c0-3-2-5.3-2.5-7.1C15.3 5.4 14 4 12 4Z",
      key: "body",
    },
  ],
  ["circle", { cx: "12", cy: "14.5", r: "3", key: "pit" }],
]);
