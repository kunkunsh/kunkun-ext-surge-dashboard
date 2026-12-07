import type { SurgeErrorCode } from "@surge-dashboard/contract";

export class SurgeError extends Error {
  readonly code: SurgeErrorCode;
  readonly status?: number;

  constructor(
    code: SurgeErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "SurgeError";
    this.code = code;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}
