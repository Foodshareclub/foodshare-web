/**
 * Request-scoped structured logger (extracted from llm-translation.ts).
 */

import { logger as sharedLogger } from "../../../_shared/logger.ts";

export class StructuredLogger {
  private requestId: string;
  private serviceName: string;
  private startTime: number;

  constructor(requestId?: string, serviceName: string = "translation") {
    this.requestId = requestId || crypto.randomUUID();
    this.serviceName = serviceName;
    this.startTime = Date.now();
  }

  getRequestId(): string {
    return this.requestId;
  }

  private context(metadata?: Record<string, unknown>): Record<string, unknown> {
    return {
      requestId: this.requestId,
      service: this.serviceName,
      duration_ms: Date.now() - this.startTime,
      ...metadata,
    };
  }

  debug(action: string, metadata?: Record<string, unknown>): void {
    sharedLogger.debug(action, this.context(metadata));
  }

  info(action: string, metadata?: Record<string, unknown>): void {
    sharedLogger.info(action, this.context(metadata));
  }

  warn(action: string, metadata?: Record<string, unknown>): void {
    sharedLogger.warn(action, this.context(metadata));
  }

  error(action: string, metadata?: Record<string, unknown>): void {
    sharedLogger.error(action, this.context(metadata));
  }
}
