/**
 * A partner listing with no usable photo still needs a durable cover.
 *
 * The decision is deliberately separate from the Airtable photo resolution:
 * a title card this sync already stored is reused (the path is deterministic),
 * otherwise the caller generates one from the record's own name and address.
 * Generation failures propagate: a partner run must not fall back to a
 * zero-image or stale-photo listing.
 */

export interface PartnerCoverCurrent {
  images?: string[] | null;
  cover?: Record<string, unknown>;
  profileId?: string;
}

export interface PartnerCoverInput {
  title: string;
  address: string;
  locationType: string;
  current?: PartnerCoverCurrent;
  fallbackOwnerId: string;
}

export interface PartnerCoverDependencies {
  generate(
    input: { title: string; description: string; postType: string },
    ownerId: string,
  ): Promise<{ images: string[]; cover: Record<string, unknown> }>;
}

/** True when the URL is a title card stored by the shared cover floor. */
export function isTitleCardUrl(url: string): boolean {
  return url.includes("/title-cards/");
}

export async function ensurePartnerCover(
  input: PartnerCoverInput,
  deps: PartnerCoverDependencies,
): Promise<{ images: string[]; cover?: Record<string, unknown> }> {
  const existing = input.current?.images?.find(isTitleCardUrl);
  if (existing) {
    return { images: [existing], cover: input.current?.cover };
  }

  const generated = await deps.generate(
    {
      title: input.title,
      description: [input.address, input.locationType].filter(Boolean).join(
        " · ",
      ),
      postType: "fridge",
    },
    input.current?.profileId ?? input.fallbackOwnerId,
  );
  return { images: generated.images, cover: generated.cover };
}
