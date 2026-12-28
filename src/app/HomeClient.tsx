"use client";

import { EmptyListingState } from "@/components/emptyState/EmptyListingState";
import NavigateButtons from "@/components/navigateButtons/NavigateButtons";
import { ProductGrid } from "@/components/productCard/ProductGrid";

import { FeedErrorAlert } from "./home-client/FeedErrorAlert";
import { useHomeClient } from "./home-client/useHomeClient";
import type { HomeClientProps } from "./home-client/types";

/**
 * HomeClient - Client wrapper for the home page
 * Automatically detects user location and shows nearby posts
 *
 * Flow:
 * 1. On mount, check if URL already has location params (server-rendered with nearby data)
 * 2. If not, request browser geolocation automatically
 * 3. Once location is obtained, fetch nearby posts from the GET read route (no server re-render)
 * 4. Update URL with history.replaceState for shareability (no navigation)
 * 5. Infinite scroll loads more pages from the GET read routes
 *
 * Container over the flat co-located home-client/ directory: state lives in
 * useHomeClient, the error-alert region is FeedErrorAlert. Behavior- and
 * UI-preserving split of the original 653-LOC monolith (t_d73d3715).
 */
export function HomeClient(props: HomeClientProps) {
  const {
    products,
    isLoading,
    handleLoadMore,
    isFetchingMore,
    hasMore,
    hasFeedError,
    handleRetry,
    isEmpty,
    productType,
    searchTerm,
    isLocationFiltered,
    displayedSearch,
    locale,
    handleClearSearch,
  } = useHomeClient(props);

  return (
    <>
      <NavigateButtons title="Show map" />
      <ProductGrid
        products={products}
        isLoading={isLoading}
        onLoadMore={handleLoadMore}
        isFetchingMore={isFetchingMore}
        hasMore={hasMore}
      />
      {hasFeedError && <FeedErrorAlert onRetry={handleRetry} />}
      {isEmpty && (
        <EmptyListingState
          productType={productType}
          searchTerm={searchTerm}
          isLocationFiltered={isLocationFiltered}
          radiusMeters={displayedSearch.radiusMeters}
          locale={locale}
          country={displayedSearch.country ?? undefined}
          onClearSearch={searchTerm ? handleClearSearch : undefined}
        />
      )}
    </>
  );
}

export default HomeClient;
