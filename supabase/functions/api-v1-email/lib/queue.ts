/**
 * Email queue processing handlers
 *
 * - GET  / — Queue stats (service/cron auth)
 * - POST /process — Process batch from queue (service/cron auth)
 * - POST /process/automation — Process automation drip queue (service/cron auth)
 */

//
// Split into per-concern modules under `queue/` (constants, content,
// classification, automation, processing, handlers). This file re-exports the
// original public surface so callers and tests keep importing `lib/queue.ts`.

export { buildEmailContent } from "./queue/content.ts";
export { getErrorCode, isHardBounce } from "./queue/classification.ts";
export { resolveAutomationEmailContent } from "./queue/automation.ts";
export { handleGetStats, handleProcess, handleProcessAutomation } from "./queue/handlers.ts";
