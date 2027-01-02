import type { NearbyCursor, NearbyPost } from "@/lib/data/nearby-posts";
import type { RadiusSource } from "@/lib/location/search-radius";
import type { Coordinates } from "@/store/zustand/useUIStore";
import type { InitialProductStateType } from "@/types/product.types";

export interface HomeClientProps {
  initialProducts: InitialProductStateType[];
  initialLoadFailed?: boolean;
  searchTerm?: string;
  productType?: string;
  /** Nearby posts with distance (when location filter is active) */
  nearbyPosts?: NearbyPost[] | null;
  /** Whether location filter is currently active */
  isLocationFiltered?: boolean;
  /** Server-confirmed distance=any: never resolve or fetch a radius */
  isUnrestricted?: boolean;
  /** Current radius in meters */
  radiusMeters?: number;
  /** Why that radius was chosen: URL, saved profile, or regional default */
  radiusSource?: RadiusSource;
  /** Whether more pages are available (from server) */
  initialHasMore?: boolean;
  /** Keyset cursor for next page (from server) */
  initialNextCursor?: NearbyCursor | number | null;
  /** Initial user location resolved on server (from cookie or edge headers) */
  initialLocation?: Coordinates | null;
}
