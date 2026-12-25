import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

export interface CategoryItemProps {
  /** Unique category identifier */
  id: string;
  /** Category display label */
  label: string;
  /** Lucide icon component */
  icon?: LucideIcon;
  /** Active/selected state */
  isActive?: boolean;
  tabIndex?: number;
  /** Click handler */
  onClick: (id: string) => void;
  /** Optional keyboard event handler for arrow key navigation */
  onKeyDown?: (e: React.KeyboardEvent) => void;
  /** Additional CSS classes */
  className?: string;
}

/**
 * Atomic CategoryItem Component
 *
 * Individual category button for the navbar category navigation.
 * Optimized for horizontal scrolling and keyboard navigation.
 *
 * @example
 * ```tsx
 * <CategoryItem
 *   id="food"
 *   label="Food"
 *   icon={<FoodIcon />}
 *   isActive={selectedCategory === "food"}
 *   onClick={handleCategoryClick}
 * />
 * ```
 */
export function CategoryItem({
  id,
  label,
  icon: Icon,
  isActive = false,
  tabIndex,
  onClick,
  onKeyDown: externalOnKeyDown,
  className,
}: CategoryItemProps) {
  const handleClick = () => {
    onClick(id);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Handle Enter/Space for activation
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick(id);
    }
    // Call external handler for arrow key navigation
    externalOnKeyDown?.(e);
  };

  return (
    <button
      type="button"
      role="tab"
      data-category-id={id}
      data-category-active={isActive ? "true" : undefined}
      aria-selected={isActive}
      aria-label={label}
      tabIndex={tabIndex ?? (isActive ? 0 : -1)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        "group relative flex min-h-12 min-w-12 flex-col items-center justify-center gap-1 px-2.5 py-1.5 sm:px-3",
        "transition-all duration-200 motion-reduce:transition-none cursor-pointer",
        isActive ? "text-foreground font-semibold" : "text-muted-foreground font-medium hover:text-foreground",
        "rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        className,
      )}
    >
      {Icon && (
        <span
          className={cn(
            "transition-all duration-200 group-hover:scale-105 motion-reduce:transition-none",
            isActive ? "text-foreground" : "text-muted-foreground group-hover:text-foreground",
          )}
          aria-hidden="true"
        >
          <Icon className="size-5 md:size-6" strokeWidth={isActive ? 2.1 : 1.6} />
        </span>
      )}
      <span
        className={cn(
          "select-none whitespace-nowrap text-xs transition-colors duration-200",
          isActive ? "font-semibold text-foreground" : "font-medium text-muted-foreground group-hover:text-foreground",
        )}
      >
        {label}
      </span>

      {/* Airbnb Active Indicator - Bottom Border (fallback when CSS anchor positioning is unavailable) */}
      {isActive && (
        <div data-category-indicator className="absolute bottom-0 inset-x-2 h-0.5 bg-foreground rounded-full" />
      )}
      {!isActive && (
        <div className="absolute bottom-0 inset-x-3 h-0.5 bg-muted-foreground/30 rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
      )}
    </button>
  );
}
