/**
 * In-memory cache for the Vault secrets the `main` router injects into every
 * function worker.
 *
 * The router reads Vault before it creates a worker, so that read is on the
 * request path. A failed read used to leave the cache empty and un-dated, so
 * every request retried it and waited the full five-second timeout -- turning
 * a Vault hiccup into stack-wide latency. It also replaced the cached secrets
 * with the result of the failed read, so a secret that only exists in Vault
 * disappeared from every worker until a later read happened to work.
 *
 * This cache keeps the last known good snapshot, retries a failed refresh only
 * after a backoff, shares one in-flight refresh between concurrent requests,
 * and merges a partial read over the snapshot instead of dropping the names
 * that could not be read.
 */

import { VAULT_CACHE_TTL_MS, VAULT_FAILURE_BACKOFF_MS } from "../_shared/vault-policy.ts";

export type VaultSecretPair = [string, string];

export interface VaultSecretsSnapshot {
  entries: VaultSecretPair[];
  /** Names whose value could not be read. */
  unreadable: number;
}

export interface VaultSecretCacheOptions {
  /** Reads Vault. A throw is a failed refresh; the previous snapshot is kept. */
  load: () => Promise<VaultSecretsSnapshot>;
  /** How long a successful snapshot is served. */
  ttlMs?: number;
  /** How long a failed refresh suppresses the next attempt. */
  failureBackoffMs?: number;
  /** Clock seam for tests. */
  now?: () => number;
  /** Called once per failed refresh, not once per request waiting on it. */
  onFailure?: (error: unknown) => void;
}

export const DEFAULT_VAULT_TTL_MS = VAULT_CACHE_TTL_MS;
export const DEFAULT_VAULT_FAILURE_BACKOFF_MS = VAULT_FAILURE_BACKOFF_MS;

export interface VaultSecretCache {
  /** The current snapshot, refreshed when due. Never throws. */
  get(): Promise<readonly VaultSecretPair[]>;
}

export function createVaultSecretCache(options: VaultSecretCacheOptions): VaultSecretCache {
  const ttlMs = options.ttlMs ?? DEFAULT_VAULT_TTL_MS;
  const failureBackoffMs = options.failureBackoffMs ?? DEFAULT_VAULT_FAILURE_BACKOFF_MS;
  // Read the clock at call time, not at module load: the router's tests move
  // Date.now to exercise expiry, and a captured reference would ignore them.
  const now = options.now ?? (() => Date.now());

  let snapshot: VaultSecretPair[] = [];
  let freshUntil = 0;
  let retryAt = 0;
  let inFlight: Promise<readonly VaultSecretPair[]> | null = null;

  async function refresh(): Promise<readonly VaultSecretPair[]> {
    try {
      const { entries, unreadable } = await options.load();
      // Every requested name failing is an outage, not an empty Vault. Treating
      // it as a successful empty read would drop the snapshot this cache exists
      // to keep.
      if (unreadable > 0 && entries.length === 0) {
        throw new Error(`Vault read failed for all ${unreadable} requested secrets`);
      }
      snapshot = unreadable > 0 ? merge(snapshot, entries) : entries;
      freshUntil = now() + ttlMs;
      retryAt = 0;
      return snapshot;
    } catch (error) {
      retryAt = now() + failureBackoffMs;
      try {
        options.onFailure?.(error);
      } catch {
        // Reporting a failure must not break the fallback the cache provides.
      }
      return snapshot;
    }
  }

  return {
    async get(): Promise<readonly VaultSecretPair[]> {
      const at = now();
      if (freshUntil > at || retryAt > at) {
        return snapshot;
      }
      if (!inFlight) {
        inFlight = refresh().finally(() => {
          inFlight = null;
        });
      }
      return await inFlight;
    },
  };
}

/** A partial read must not erase the names that could not be read this time. */
function merge(
  previous: readonly VaultSecretPair[],
  entries: readonly VaultSecretPair[],
): VaultSecretPair[] {
  const merged = new Map(previous);
  for (const [name, value] of entries) {
    merged.set(name, value);
  }
  return [...merged];
}
