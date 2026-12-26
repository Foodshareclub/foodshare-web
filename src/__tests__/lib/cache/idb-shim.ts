/**
 * Minimal in-memory IndexedDB for unit tests.
 *
 * The cache modules under test (`lib/cache/multi-layer.ts`, `lib/map-cache.ts`)
 * talk to IndexedDB through the standard DOM surface. The test environment
 * (happy-dom) does not provide it, so without a shim every L2 path silently
 * degrades to a miss and the layering / TTL / invalidation logic never runs.
 *
 * The shim is deliberately small but faithful on the semantics the modules
 * rely on:
 *
 *  - events fire on a microtask, never synchronously — callers assign
 *    `onsuccess` after the call returns, exactly as with real IndexedDB;
 *  - an index whose keyPath resolves to `undefined` on a record indexes
 *    nothing. That is real IndexedDB behaviour, and it is what makes
 *    multi-layer's L2 indexes (created on "expiresAt"/"tags", which live
 *    inside the stored `entry`, not at the record top level) observably
 *    empty — the shim must not paper over that;
 *  - multiEntry indexes expand array values into one entry per element;
 *  - cursors snapshot their entries at open time and iterate in key order.
 *
 * Install with `installIndexedDBShim()` BEFORE any cache operation, and call
 * `resetIndexedDBShim()` between tests that must not see each other's data.
 */

type EventHandler = ((event: { target: unknown }) => void) | null;

class ShimRequest {
  result: unknown;
  error: unknown = null;
  onsuccess: EventHandler = null;
  onerror: EventHandler = null;
  onupgradeneeded: EventHandler = null;
}

function fire(request: ShimRequest, result: unknown): void {
  request.result = result;
  queueMicrotask(() => request.onsuccess?.({ target: request }));
}

function extractKey(record: unknown, keyPath: string): unknown {
  if (record === null || typeof record !== "object") return undefined;
  let value: unknown = record;
  for (const part of keyPath.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Numeric and string ordering only — every key in these stores is one or the other. */
function compareKeys(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return 0;
}

class ShimKeyRange {
  constructor(
    private readonly lower: unknown,
    private readonly upper: unknown,
    private readonly lowerOpen: boolean,
    private readonly upperOpen: boolean,
  ) {}

  static only(bound: unknown): ShimKeyRange {
    return new ShimKeyRange(bound, bound, false, false);
  }

  static upperBound(bound: unknown, open = false): ShimKeyRange {
    return new ShimKeyRange(undefined, bound, false, open);
  }

  static lowerBound(bound: unknown, open = false): ShimKeyRange {
    return new ShimKeyRange(bound, undefined, open, false);
  }

  static bound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): ShimKeyRange {
    return new ShimKeyRange(lower, upper, lowerOpen, upperOpen);
  }

  contains(key: unknown): boolean {
    if (this.lower !== undefined) {
      const cmp = compareKeys(key, this.lower);
      if (cmp < 0 || (cmp === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const cmp = compareKeys(key, this.upper);
      if (cmp > 0 || (cmp === 0 && this.upperOpen)) return false;
    }
    return true;
  }
}

interface IndexSpec {
  keyPath: string;
  multiEntry: boolean;
}

interface IndexEntry {
  key: unknown;
  pk: string;
}

interface CursorPosition {
  key: unknown;
  value: unknown;
  pk: string;
}

class ShimObjectStore {
  readonly records = new Map<string, unknown>();
  private readonly indexSpecs = new Map<string, IndexSpec>();
  private readonly indexEntries = new Map<string, IndexEntry[]>();

  constructor(
    readonly name: string,
    private readonly keyPath: string | null,
  ) {}

  createIndex(name: string, keyPath: string, options?: { unique?: boolean; multiEntry?: boolean }): void {
    this.indexSpecs.set(name, { keyPath, multiEntry: options?.multiEntry === true });
    this.indexEntries.set(name, []);
  }

  private reindex(pk: string, value: unknown): void {
    for (const [name, spec] of this.indexSpecs) {
      const entries = this.indexEntries.get(name)!;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].pk === pk) entries.splice(i, 1);
      }
      const resolved = extractKey(value, spec.keyPath);
      if (resolved === undefined) continue; // real IDB: undefined keyPath → record not indexed
      if (spec.multiEntry && Array.isArray(resolved)) {
        for (const element of resolved) {
          if (element !== undefined) entries.push({ key: element, pk });
        }
      } else if (!spec.multiEntry) {
        entries.push({ key: resolved, pk });
      }
    }
  }

  private purgeIndex(pk: string): void {
    for (const entries of this.indexEntries.values()) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].pk === pk) entries.splice(i, 1);
      }
    }
  }

  private primaryKeyOf(value: unknown): string {
    const key = this.keyPath ? extractKey(value, this.keyPath) : undefined;
    return String(key);
  }

  put(value: unknown): ShimRequest {
    const request = new ShimRequest();
    queueMicrotask(() => {
      const pk = this.primaryKeyOf(value);
      this.records.set(pk, value);
      this.reindex(pk, value);
      fire(request, undefined);
    });
    return request;
  }

  get(key: unknown): ShimRequest {
    const request = new ShimRequest();
    queueMicrotask(() => fire(request, this.records.get(String(key))));
    return request;
  }

  delete(key: unknown): ShimRequest {
    const request = new ShimRequest();
    queueMicrotask(() => {
      const pk = String(key);
      this.records.delete(pk);
      this.purgeIndex(pk);
      fire(request, undefined);
    });
    return request;
  }

  clear(): ShimRequest {
    const request = new ShimRequest();
    queueMicrotask(() => {
      this.records.clear();
      for (const entries of this.indexEntries.values()) entries.length = 0;
      fire(request, undefined);
    });
    return request;
  }

  count(): ShimRequest {
    const request = new ShimRequest();
    queueMicrotask(() => fire(request, this.records.size));
    return request;
  }

  private snapshot(positions: CursorPosition[]): ShimRequest {
    const request = new ShimRequest();
    let pos = -1;
    const advance = (): void => {
      pos += 1;
      if (pos >= positions.length) {
        fire(request, null);
        return;
      }
      const position = positions[pos];
      const cursor = {
        key: position.key,
        value: position.value,
        primaryKey: position.pk,
        delete: (): void => {
          this.records.delete(position.pk);
          this.purgeIndex(position.pk);
        },
        continue: (): void => {
          advance();
        },
      };
      fire(request, cursor);
    };
    queueMicrotask(advance);
    return request;
  }

  openCursor(range?: ShimKeyRange): ShimRequest {
    const positions: CursorPosition[] = [...this.records.entries()]
      .filter(([pk]) => !range || range.contains(pk))
      .map(([pk, value]) => ({ key: pk, value, pk }));
    positions.sort((a, b) => compareKeys(a.key, b.key));
    return this.snapshot(positions);
  }

  index(name: string): { openCursor(range?: ShimKeyRange): ShimRequest } {
    const spec = this.indexSpecs.get(name);
    if (!spec) throw new Error(`NotError: index "${name}" not found on store "${this.name}"`);
    return {
      openCursor: (range?: ShimKeyRange): ShimRequest => {
        const positions: CursorPosition[] = (this.indexEntries.get(name) ?? [])
          .filter((entry) => !range || range.contains(entry.key))
          .map((entry) => ({ key: entry.key, value: this.records.get(entry.pk), pk: entry.pk }));
        positions.sort((a, b) => compareKeys(a.key, b.key));
        return this.snapshot(positions);
      },
    };
  }
}

class ShimDatabase {
  private readonly stores = new Map<string, ShimObjectStore>();

  readonly objectStoreNames = {
    contains: (name: string): boolean => this.stores.has(name),
  };

  createObjectStore(name: string, options?: { keyPath?: string }): ShimObjectStore {
    const store = new ShimObjectStore(name, options?.keyPath ?? null);
    this.stores.set(name, store);
    return store;
  }

  transaction(_storeNames: string | string[], _mode?: string): { objectStore(name: string): ShimObjectStore } {
    return {
      objectStore: (name: string): ShimObjectStore => {
        const store = this.stores.get(name);
        if (!store) throw new Error(`NotFoundError: object store "${name}" not found`);
        return store;
      },
    };
  }
}

const databases = new Map<string, ShimDatabase>();

function open(name: string, _version: number): ShimRequest {
  const request = new ShimRequest();
  queueMicrotask(() => {
    let db = databases.get(name);
    const isNew = db === undefined;
    if (!db) {
      db = new ShimDatabase();
      databases.set(name, db);
    }
    if (isNew) {
      request.result = db;
      request.onupgradeneeded?.({ target: request });
    }
    fire(request, db);
  });
  return request;
}

export function installIndexedDBShim(): void {
  const globals = globalThis as Record<string, unknown>;
  globals.indexedDB = { open } as unknown as IDBFactory;
  globals.IDBKeyRange = ShimKeyRange as unknown as typeof IDBKeyRange;
}

export function resetIndexedDBShim(): void {
  databases.clear();
}
