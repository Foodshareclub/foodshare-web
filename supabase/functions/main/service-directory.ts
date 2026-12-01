/**
 * The function directories the `main` router can dispatch into.
 *
 * `isValidServiceName` answers "is this name shaped like a function?", not
 * "is this function deployed?". The set of deployed functions is the set of
 * directories under the functions root, so a name that passes validation and
 * has no directory is reported by the runtime as a worker that failed to
 * start, and the router turns that into a 500 -- the same answer as a
 * function that ran and crashed. A typo in a path, a function that was
 * removed and a function that is down are then indistinguishable, to a client
 * and to whatever watches the 500s.
 *
 * The lookup is deliberately fallible, and the caller must respect that:
 *
 *   - `true`  -- the directory exists, dispatch normally
 *   - `false` -- it does not exist, answer 404
 *   - `null`  -- the listing itself failed, so the caller must NOT claim the
 *                function is missing; fall through to the runtime as before
 *
 * The last successful listing is kept across a failed refresh, so a transient
 * filesystem error cannot 404 a function that is running.
 */

/** The functions root inside the edge-runtime container (see compose.yaml). */
export const FUNCTIONS_ROOT = "/home/deno/functions";

/** How long a directory listing is trusted before it is read again. */
export const DIRECTORY_CACHE_TTL_MS = 30_000;

export type DirectoryLister = (root: string) => Promise<string[]>;

export interface DirectoryEntry {
  name: string;
  isDirectory: boolean;
}

/**
 * The directory names among a directory's entries. The filtering is separated
 * from the reading so it is exercised without a filesystem.
 */
export async function namesFromEntries(
  entries: AsyncIterable<DirectoryEntry>,
): Promise<string[]> {
  const names: string[] = [];
  for await (const entry of entries) {
    if (entry.isDirectory) names.push(entry.name);
  }
  return names;
}

/** Reads the function directory names under `root`; throws when it cannot. */
export const readDirectoryNames: DirectoryLister = (root) => namesFromEntries(Deno.readDir(root));

export interface ServiceDirectory {
  /**
   * Whether a function directory exists. `null` means the directory could not
   * be listed, which is not evidence that the function is missing.
   */
  isKnown(name: string): Promise<boolean | null>;
}

export function createServiceDirectory(
  lister: DirectoryLister = readDirectoryNames,
  root: string = FUNCTIONS_ROOT,
  ttlMs: number = DIRECTORY_CACHE_TTL_MS,
  now: () => number = Date.now,
): ServiceDirectory {
  // `null` until the first successful listing: an empty set would make every
  // function look missing, which is the one answer this must never invent.
  let known: Set<string> | null = null;
  let listedAt = 0;
  let inFlight: Promise<Set<string> | null> | null = null;

  const refresh = async (): Promise<Set<string> | null> => {
    try {
      return new Set(await lister(root));
    } catch {
      return null;
    }
  };

  const load = async (): Promise<Set<string> | null> => {
    if (known !== null && now() - listedAt < ttlMs) return known;
    if (inFlight === null) {
      // Concurrent requests share one listing rather than each reading the
      // directory, and the slot is cleared before the result is awaited so a
      // rejection cannot leave every later request waiting on it.
      inFlight = refresh().then((names) => {
        inFlight = null;
        if (names !== null) {
          known = names;
          listedAt = now();
        }
        return names ?? known;
      });
    }
    return await inFlight;
  };

  return {
    async isKnown(name: string): Promise<boolean | null> {
      const names = await load();
      return names === null ? null : names.has(name);
    },
  };
}
