import { downloadImage } from "../_shared/image-utils.ts";
import { storeVerifiedPartnerPhoto } from "../_shared/partner-sync/photo.ts";
import { STORAGE_BUCKETS } from "../_shared/storage-constants.ts";
import { getAdminClient } from "../_shared/supabase.ts";
import { uploadImage } from "../_shared/upload-image.ts";

const SYSTEM_OWNER = "00000000-0000-0000-0000-000000000001";

export function notionImageRedirect(location: string | null): string {
  const asset = location ? new URL(location) : null;
  if (
    !asset || asset.origin !== "https://img.notionusercontent.com" ||
    asset.username || asset.password
  ) {
    throw new Error("Unexpected Notion image redirect");
  }
  return asset.href;
}

async function downloadNotionImage(source: string): Promise<Uint8Array> {
  const response = await fetch(source, { redirect: "manual", signal: AbortSignal.timeout(8000) });
  await response.body?.cancel();
  if (response.status !== 302) throw new Error(`Unexpected Notion image HTTP ${response.status}`);
  return await downloadImage(notionImageRedirect(response.headers.get("location")));
}

export async function stagePhoto(
  source: string,
  download = downloadNotionImage,
): Promise<string> {
  const admin = getAdminClient();
  const { url } = await storeVerifiedPartnerPhoto(
    source,
    (digest, format) => `${SYSTEM_OWNER}/partner-sacramento/${digest}.${format}`,
    {
      download,
      store: async (path, bytes, contentType) =>
        (await uploadImage(admin, STORAGE_BUCKETS.POSTS, path, bytes, contentType)).publicUrl,
      readback: downloadImage,
    },
  );
  return url;
}
