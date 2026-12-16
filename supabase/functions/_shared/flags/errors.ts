/**
 * Flag evaluation errors.
 *
 * `FlagProviderError` — the provider's source of truth failed.
 * `FlagNotFoundError` — the provider resolved but the flag key is unknown.
 *
 * `FlagClient.booleanValue` maps both onto the caller's default value with
 * `reason: "ERROR"` (OpenFeature semantics: the client never throws); the
 * strict batch path (`FlagClient.resolveAll`) lets them propagate for
 * transports that must distinguish "flags resolved" from "flag service down".
 */

/** The provider's backend failed (network, RPC error, malformed payload). */
export class FlagProviderError extends Error {
  readonly providerName: string;

  constructor(providerName: string, message: string) {
    super(`[flags:${providerName}] ${message}`);
    this.name = "FlagProviderError";
    this.providerName = providerName;
  }
}

/** The provider resolved, but the flag key is unknown to it. */
export class FlagNotFoundError extends Error {
  readonly flagKey: string;

  constructor(flagKey: string) {
    super(`[flags] unknown flag key: ${flagKey}`);
    this.name = "FlagNotFoundError";
    this.flagKey = flagKey;
  }
}
