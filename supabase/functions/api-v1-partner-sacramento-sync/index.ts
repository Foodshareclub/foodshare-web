import { createAPIHandler } from "../_shared/api-handler.ts";
import { logger } from "../_shared/logger.ts";
import { requireServiceAuth } from "../_shared/service-auth.ts";
import { getAdminClient } from "../_shared/supabase.ts";
import { defaultCoverEnsureDependencies } from "../api-v1-images/lib/cover-ensure.ts";
import { fetchDirectory } from "./notion.ts";
import { stagePhoto } from "./photo.ts";
import { readPublication, reviewDirectory, snapshotId, verifyStagedCovers } from "./publication.ts";

async function publish(request: Request): Promise<Response> {
  const input = readPublication(await request.json().catch(() => null));
  if (!input) return Response.json({ outcome: "invalid_publication" }, { status: 400 });

  try {
    const directory = await fetchDirectory();
    if (await snapshotId(directory) !== input.snapshot) {
      return Response.json({ outcome: "directory_changed" }, { status: 409 });
    }
    const { publishable: sites, held } = reviewDirectory(directory);
    const ids = new Set(sites.map((site) => site.sourceId));
    if ([...input.covers.keys()].some((id) => !ids.has(id))) {
      return Response.json({ outcome: "cover_for_unknown_site" }, { status: 400 });
    }
    await verifyStagedCovers(input.covers);
    const { data, error } = await getAdminClient().rpc("apply_sacramento_pantry_import", {
      p_sites: sites.map((site) => ({
        ...site,
        coverUrl: input.covers.get(site.sourceId) ?? null,
      })),
      p_live: true,
    });
    if (error) {
      logger.warn("Sacramento pantry publication rejected", { code: error.code });
      return Response.json({ outcome: "publication_rejected" }, { status: 409 });
    }
    return Response.json({ outcome: "ok", actions: data, held });
  } catch {
    logger.warn("Sacramento pantry publication failed");
    return Response.json({ outcome: "publication_failed" }, { status: 502 });
  }
}

async function sync(requestId: string): Promise<Response> {
  try {
    const directory = await fetchDirectory();
    const { publishable, held } = reviewDirectory(directory);
    const admin = getAdminClient();
    const plan = await admin.rpc("apply_sacramento_pantry_import", {
      p_sites: publishable,
      p_live: false,
    });
    if (plan.error || !Array.isArray(plan.data) || plan.data.length !== publishable.length) {
      logger.warn("Sacramento pantry sync plan rejected", { code: plan.error?.code });
      return Response.json({ outcome: "publication_rejected", held }, { status: 409 });
    }
    const dependencies = defaultCoverEnsureDependencies(admin, requestId);
    const covered = new Set(
      (plan.data as { sourceId: string; hasCover: boolean }[])
        .filter((action) => action.hasCover)
        .map((action) => action.sourceId),
    );
    const sites: (typeof publishable[number] & { coverUrl: string | null })[] = [];
    for (const site of publishable) {
      let coverUrl: string | null = null;
      if (!covered.has(site.sourceId)) {
        if (site.sourcePhotoUrl) {
          coverUrl = await stagePhoto(site.sourcePhotoUrl).catch(() => null);
        }
        if (!coverUrl) {
          const bytes = await dependencies.generate({
            title: site.postType === "fridge"
              ? "Community fridge illustration"
              : "Community pantry illustration",
            description: site.description,
            postType: site.postType,
            images: [],
          });
          coverUrl = await stagePhoto(site.sourceId, () => Promise.resolve(bytes));
        }
      }
      sites.push({ ...site, coverUrl });
    }
    if (await snapshotId(await fetchDirectory()) !== await snapshotId(directory)) {
      return Response.json({ outcome: "directory_changed" }, { status: 409 });
    }
    const { data, error } = await admin.rpc("apply_sacramento_pantry_import", {
      p_sites: sites,
      p_live: true,
    });
    if (error) {
      logger.warn("Sacramento pantry sync publication rejected", { code: error.code });
      return Response.json({ outcome: "publication_rejected", held }, { status: 409 });
    }
    logger.info("Sacramento pantry sync completed", { count: sites.length, held: held.length });
    return Response.json({ outcome: "ok", actions: data, held });
  } catch {
    logger.warn("Sacramento pantry sync failed");
    return Response.json({ outcome: "sync_failed" }, { status: 502 });
  }
}

Deno.serve(createAPIHandler({
  service: "api-v1-partner-sacramento-sync",
  version: "1.0.0",
  requireAuth: false,
  csrf: false,
  rateLimit: { limit: 6, windowMs: 60_000, keyBy: "ip" },
  routes: {
    POST: {
      handler: async ({ request, ctx }) => {
        requireServiceAuth(request);
        const params = new URL(request.url).searchParams;
        if (params.get("mode") === "sync") return await sync(ctx?.requestId ?? "");
        if (params.get("mode") === "live") return await publish(request);
        const sourceId = params.get("stage_cover");
        if (!sourceId || !/^[0-9a-f-]{36}$/.test(sourceId)) {
          return Response.json({ outcome: "invalid_source_id" }, { status: 400 });
        }
        try {
          const site = (await fetchDirectory()).find((record) => record.sourceId === sourceId);
          if (!site?.active) return Response.json({ outcome: "site_unavailable" }, { status: 404 });
          if (!site.sourcePhotoUrl) {
            return Response.json({ outcome: "source_cover_missing" }, { status: 409 });
          }
          const coverUrl = await stagePhoto(site.sourcePhotoUrl);
          return Response.json({ outcome: "ok", sourceId, coverUrl });
        } catch {
          logger.warn("Sacramento pantry cover staging failed", { sourceId });
          return Response.json({ outcome: "cover_staging_failed" }, { status: 502 });
        }
      },
    },
    GET: {
      handler: async ({ request }) => {
        requireServiceAuth(request);
        if (new URL(request.url).searchParams.get("mode") === "live") {
          return Response.json({ outcome: "publication_requires_post" }, { status: 409 });
        }
        try {
          const sites = await fetchDirectory();
          if (new URL(request.url).searchParams.get("mode") !== "plan") {
            return Response.json({ outcome: "ok", mode: "preview", sites });
          }
          const { publishable, held } = reviewDirectory(sites);
          const { data, error } = await getAdminClient().rpc(
            "apply_sacramento_pantry_import",
            {
              p_sites: publishable,
              p_live: false,
            },
          );
          if (error) {
            logger.warn("Sacramento pantry import plan failed", { code: error.code });
            return Response.json({ outcome: "import_plan_unavailable" }, { status: 409 });
          }
          return Response.json({
            outcome: "ok",
            mode: "plan",
            snapshot: await snapshotId(sites),
            sites,
            actions: data,
            held,
          });
        } catch (error) {
          logger.warn("Sacramento pantry directory preview failed", {
            reason: error instanceof Error ? error.message : String(error),
          });
          return Response.json({ outcome: "directory_unavailable" }, { status: 502 });
        }
      },
    },
  },
}));
