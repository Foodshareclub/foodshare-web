import { getAdminClient } from "./supabase.ts";
import { logger } from "./logger.ts";
import { readVaultEntries } from "./vault-loader.ts";
import { VAULT_PRELOAD_NAMES } from "./vault-secret-names.ts";
import { VAULT_CACHE_TTL_MS, VAULT_FAILURE_BACKOFF_MS } from "./vault-policy.ts";

/**
 * Secret interface from vault.secrets
 */
export interface VaultSecret {
  id: string;
  name: string;
  description: string;
  secret: string;
  key_id: string;
  nonce: Uint8Array;
  created_at: string;
  updated_at: string;
}

const cache = new Map<string, string>();
const cacheExpiresAt = new Map<string, number>();
// After a failed read, serve the last known value instead of making every
// caller wait on the same timeout. Without this a hung Vault costs five
// seconds per secret read, not once per failure.
const retryAfter = new Map<string, number>();
let preloadInFlight: Promise<boolean> | null = null;
let preloadRetryAfter = 0;
const secretReadsInFlight = new Map<string, Promise<string | undefined>>();

function cacheSecret(name: string, value: string): void {
  cache.set(name, value);
  cacheExpiresAt.set(name, Date.now() + VAULT_CACHE_TTL_MS);
  retryAfter.delete(name);
}

function clearSecret(name: string): void {
  cache.delete(name);
  cacheExpiresAt.delete(name);
  retryAfter.delete(name);
}

/**
 * A successful read with no secret means the value was deleted or rotated
 * away. Clear the per-name entry before falling back: getSecretSync ignores
 * expiry, so a value left here would be served for the isolate's life. The
 * environment fallback is returned but never cached, so a secret restored in
 * Vault wins on the next read instead of hiding behind an env value. A
 * PGRST116 (not found) read takes this path: environment-only secrets cost
 * one Vault RPC per read, while a hang is still bounded by the backoff.
 */
function absentSecret(name: string): string | undefined {
  clearSecret(name);
  return Deno.env.get(name);
}

function backOffAllNames(): void {
  const until = Date.now() + VAULT_FAILURE_BACKOFF_MS;
  for (const name of VAULT_PRELOAD_NAMES) {
    retryAfter.set(name, until);
  }
}

/**
 * Fetch a secret from the Supabase Vault.
 * Falls back to Deno.env if the secret is not found in the Vault.
 */
export async function getSecret(name: string): Promise<string | undefined> {
  if (name.startsWith("R2_")) return undefined;
  const at = Date.now();
  // Check cache first
  if (cache.has(name) && at < (cacheExpiresAt.get(name) ?? 0)) {
    return cache.get(name);
  }

  if (at < (retryAfter.get(name) ?? 0)) {
    return cache.has(name) ? cache.get(name) : Deno.env.get(name);
  }

  let pending = secretReadsInFlight.get(name);
  if (!pending) {
    pending = fetchSecret(name).finally(() => secretReadsInFlight.delete(name));
    secretReadsInFlight.set(name, pending);
  }
  return await pending;
}

async function fetchSecret(name: string): Promise<string | undefined> {
  try {
    const supabase = getAdminClient();
    const { data: secret, error } = await supabase.rpc("get_vault_secret", {
      secret_name: name,
    })
      .abortSignal(AbortSignal.timeout(5_000));

    if (error) {
      if (error.code === "PGRST116") {
        return absentSecret(name);
      }
      throw error;
    }

    if (secret) {
      cacheSecret(name, secret);
      return secret;
    }
  } catch (err) {
    retryAfter.set(name, Date.now() + VAULT_FAILURE_BACKOFF_MS);
    logger.error("Failed to fetch secret from Vault", { name, error: err });
    // Serve the last known good value, then the environment. A failed refresh
    // must not erase a secret the caller already had.
    return cache.has(name) ? cache.get(name) : Deno.env.get(name);
  }

  return absentSecret(name);
}

/**
 * Fetch a secret synchronously from cache or Deno.env fallback.
 * Assumes loadAllSecrets() has been called.
 */
export function getSecretSync(name: string): string | undefined {
  if (name.startsWith("R2_")) return undefined;
  if (cache.has(name)) {
    return cache.get(name);
  }
  return Deno.env.get(name);
}

/**
 * Pre-load all secrets from the Vault into cache.
 * Useful at startup to avoid multiple queries.
 */
export async function loadAllSecrets(): Promise<boolean> {
  // A total failure is retryable, but not on every request: the backoff that
  // the individual reads honour covers the preload too.
  if (Date.now() < preloadRetryAfter) {
    return false;
  }
  if (!preloadInFlight) {
    preloadInFlight = preloadSecrets().finally(() => {
      preloadInFlight = null;
    });
  }
  return await preloadInFlight;
}

async function preloadSecrets(): Promise<boolean> {
  try {
    const supabase = getAdminClient();
    const signal = AbortSignal.timeout(5_000);
    // Vault is intentionally not an exposed PostgREST schema. Use the existing
    // service-role-only RPC and isolate decryption failures per requested name.
    const { entries: data, unreadable } = await readVaultEntries(
      VAULT_PRELOAD_NAMES,
      (name) =>
        supabase.rpc("get_vault_secret", { secret_name: name }).abortSignal(
          signal,
        ),
    );
    if (unreadable) {
      logger.warn(
        "Some Vault entries are unreadable; using environment fallback for those entries",
        { count: unreadable },
      );
    }

    // Every requested name failing is an outage, not an empty Vault. Back the
    // names off so the next getSecret serves the cache or the environment
    // instead of waiting on the same timeout again.
    if (data.length === 0 && unreadable > 0) {
      backOffAllNames();
      preloadRetryAfter = Date.now() + VAULT_FAILURE_BACKOFF_MS;
      return false;
    }

    for (const item of data) {
      if (item.name && item.decrypted_secret) {
        cacheSecret(item.name, item.decrypted_secret);
      }
    }
    preloadRetryAfter = 0;
    logger.info("Vault secrets loaded into cache", { count: data.length });
    return true;
  } catch (err) {
    backOffAllNames();
    preloadRetryAfter = Date.now() + VAULT_FAILURE_BACKOFF_MS;
    logger.error("Failed to load all secrets from Vault", { error: err });
    return false;
  }
}
