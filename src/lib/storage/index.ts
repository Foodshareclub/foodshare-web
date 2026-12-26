/**
 * Storage utilities index
 * Re-exports all storage clients and helpers
 */

// Redis (KV Cache)
export { getRedis, cache, rateLimiter, lock, REDIS_KEYS, CACHE_TTL } from "./redis";
export type { RateLimitResult, CacheTTL } from "./redis";

// Upstash Vector (Embeddings)
export {
  getVectorIndex,
  upsertVectors,
  upsertVector,
  querySimilar,
  querySimilarByType,
  fetchVectors,
  deleteVectors,
  deleteVectorsByType,
  getIndexStats,
  VECTOR_NAMESPACES,
} from "./vector";
export type { VectorMetadata, VectorContentType, VectorUpsertItem, VectorQueryResult, VectorNamespace } from "./vector";

// Upstash Search (Full-text Search)
export {
  getSearchClient,
  indexDocument,
  indexDocuments,
  searchDocuments,
  deleteDocument,
  deleteDocuments,
  indexProduct,
  indexProducts,
  searchProducts,
  removeProductFromSearch,
  removeProductsFromSearch,
  SEARCH_INDEXES,
} from "./search";
export type { SearchDocument, SearchResult, SearchIndexName, ProductSearchDocument } from "./search";
