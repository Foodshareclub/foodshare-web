import { escapeValue, MotherDuckQueryError, type WarehouseQuery } from "./motherduck.ts";

export async function updateSyncMetadata(
  query: WarehouseQuery,
  tableName: string,
  recordsSynced: number,
  syncMode: string,
): Promise<void> {
  await query(
    `INSERT OR REPLACE INTO sync_metadata (table_name, last_sync_at, records_synced, sync_mode)
     VALUES (${escapeValue(tableName)}, CURRENT_TIMESTAMP, ${recordsSynced}, ${
      escapeValue(syncMode)
    })`,
  );
}

export async function getSyncStatus(
  query: WarehouseQuery,
): Promise<Array<Record<string, unknown>>> {
  try {
    return await query(
      "SELECT table_name, last_sync_at, records_synced, sync_mode FROM sync_metadata ORDER BY table_name",
    );
  } catch (error) {
    if (error instanceof MotherDuckQueryError && error.sqlState === "42P01") return [];
    throw error;
  }
}
