const COLLECTION_ID = "e36f1dd7-18f1-4647-82de-801496f9808f";
const VIEW_ID = "4d4df252-f16b-485e-8544-d94f563479aa";
const DIRECTORY = "https://nincompoopery-collective.notion.site";
const LIMIT = 100;

const INFORMATIONAL_RECORDS = new Set([
  "383bb00f-8f3e-8001-8798-f33085e14c77",
  "383bb00f-8f3e-8041-869e-e1d50b642359",
]);

type DirectorySite = {
  sourceId: string;
  sourceUrl: string;
  address: string;
  description: string;
  sourcePhotoUrl: string | null;
  latitude: number;
  longitude: number;
  active: boolean;
  postType: "fridge" | "pantry";
  hasPantry: boolean;
};

type RecordData = Record<string, unknown>;

function object(value: unknown): RecordData {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Unexpected Notion directory object");
  }
  return value as RecordData;
}

function cells(value: unknown): unknown[][] {
  if (!Array.isArray(value) || !value.every(Array.isArray)) {
    throw new Error("Unexpected Notion directory field");
  }
  return value;
}

function text(value: unknown): string {
  return cells(value).map((cell) => {
    if (typeof cell[0] !== "string") throw new Error("Unexpected Notion directory text");
    return cell[0];
  }).join("").trim();
}

function photoUrl(properties: RecordData, id: string): string | null {
  const links = cells(properties["x_=p"] ?? []).flatMap((cell) => cells(cell[1] ?? []));
  const attachment = links.find((link) => link[0] === "a")?.[1];
  if (typeof attachment !== "string" || !/^attachment:[0-9a-f-]{36}:[^/]+$/i.test(attachment)) {
    return null;
  }
  const query = new URLSearchParams({ table: "block", id, width: "960", cache: "v2" });
  return `${DIRECTORY}/image/${encodeURIComponent(attachment)}?${query}`;
}

export function parseDirectory(payload: unknown): DirectorySite[] {
  const root = object(payload);
  const result = object(root.result);
  const group = object(object(result.reducerResults).collection_group_results);
  const ids = group.blockIds;
  if (
    !Array.isArray(ids) || ids.length === 0 || ids.length >= LIMIT ||
    result.sizeHint !== ids.length || new Set(ids).size !== ids.length ||
    !ids.every((id) => typeof id === "string" && /^[0-9a-f-]{36}$/.test(id))
  ) {
    throw new Error("Notion directory returned an incomplete snapshot");
  }
  const blocks = object(object(root.recordMap).block);
  const sites: DirectorySite[] = [];
  for (const id of ids) {
    if (INFORMATIONAL_RECORDS.has(id)) continue;
    let block = object(blocks[id]);
    while (block.value !== undefined) block = object(block.value);
    const properties = object(block.properties);
    const title = text(properties.title);
    const description = text(properties.KFT_ ?? []);
    const annotations = cells(properties["@\\|R"]).flatMap((cell) => cells(cell[1] ?? []));
    const places = annotations.filter((annotation) => annotation[0] === "plc");
    if (places.length !== 1) throw new Error("Expected one location per Notion site");
    const place = object(places[0][1]);
    const { address, lat, lon } = place;
    if (
      !title || typeof address !== "string" || !address.trim() ||
      typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90 ||
      typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180
    ) {
      throw new Error("Invalid Notion directory location");
    }
    const hasFridge = /\b(?:free fridge|community fridge|refrigerator)\b/i.test(description);
    sites.push({
      sourceId: id,
      sourceUrl: `${DIRECTORY}/${id.replaceAll("-", "")}`,
      address,
      description,
      sourcePhotoUrl: photoUrl(properties, id),
      latitude: lat,
      longitude: lon,
      active: !/^\(note: this location was down\b/i.test(title),
      postType: hasFridge ? "fridge" : "pantry",
      hasPantry: hasFridge && /\b(?:pantry|shelving|shelves)\b/i.test(description),
    });
  }
  if (sites.length === 0) throw new Error("Notion directory contains no locations");
  return sites;
}

export async function fetchDirectory(fetcher: typeof fetch = fetch) {
  // Public Notion Sites includes the pin coordinates alongside the published entries.
  const response = await fetcher(`${DIRECTORY}/api/v3/queryCollection`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({
      collectionId: COLLECTION_ID,
      collectionViewId: VIEW_ID,
      source: { type: "collection", id: COLLECTION_ID },
      loader: {
        type: "reducer",
        reducers: { collection_group_results: { type: "results", limit: LIMIT } },
        sort: [],
        searchQuery: "",
        userTimeZone: "America/Los_Angeles",
      },
    }),
  });
  if (!response.ok) throw new Error(`Notion directory returned HTTP ${response.status}`);
  return parseDirectory(await response.json());
}
