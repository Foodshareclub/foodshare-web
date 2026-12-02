import type { fetchDirectory } from "./notion.ts";

type Site = Awaited<ReturnType<typeof fetchDirectory>>[number];

const COVER_URL =
  /^https:\/\/api[.]foodshare[.]club\/storage\/v1\/object\/public\/posts\/00000000-0000-0000-0000-000000000001\/partner-sacramento\/[0-9a-f]{64}[.](jpeg|png|webp|gif)$/;

export function reviewDirectory(sites: Site[]) {
  const active = sites.filter((site) => site.active);
  const held = active.filter((site) =>
    site.sourceId === "382bb00f-8f3e-80ad-a602-d7c55bbff9f7" &&
    /^928\s+Lampasas\s+Ave\b/i.test(site.address.trim())
  ).map(({ sourceId, address }) => ({ sourceId, address, reason: "address_conflict" as const }));
  const heldIds = new Set(held.map(({ sourceId }) => sourceId));
  return { publishable: active.filter(({ sourceId }) => !heldIds.has(sourceId)), held };
}

export async function snapshotId(sites: Site[]): Promise<string> {
  const sorted = [...sites].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(sorted)),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function readPublication(value: unknown) {
  if (!value || typeof value !== "object" || !("snapshot" in value) || !("covers" in value)) {
    return null;
  }
  const { snapshot, covers } = value;
  if (typeof snapshot !== "string" || !/^[0-9a-f]{64}$/.test(snapshot)) return null;
  if (!covers || typeof covers !== "object" || Array.isArray(covers)) return null;
  const entries = Object.entries(covers);
  if (
    entries.length > 99 ||
    entries.some(([id, url]) =>
      !/^[0-9a-f-]{36}$/.test(id) || typeof url !== "string" || !COVER_URL.test(url)
    )
  ) return null;
  return { snapshot, covers: new Map<string, string>(entries) };
}

export async function verifyStagedCovers(
  covers: Map<string, string>,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const urls = [...new Set(covers.values())];
  for (let offset = 0; offset < urls.length; offset += 5) {
    await Promise.all(
      urls.slice(offset, offset + 5).map(async (url) => {
        const response = await fetcher(url, {
          method: "HEAD",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
          throw new Error("Staged cover is unavailable");
        }
      }),
    );
  }
}
