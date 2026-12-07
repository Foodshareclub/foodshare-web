/** An error that is safe to return to the agent, with a stable code. */
export class OpsError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "OpsError";
    this.code = code;
    this.status = status;
  }
}

export function asOpsError(error: unknown): OpsError {
  if (error instanceof OpsError) return error;
  return new OpsError("OPS_INTERNAL_ERROR", 500, "The ops API could not complete the request");
}
