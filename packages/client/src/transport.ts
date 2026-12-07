import type { SurgeAllowedMethod, SurgeReadOnlyRoute } from "@surge-dashboard/contract";
import type { ValidatedProfile } from "@surge-dashboard/core";

export interface SurgeRequest {
  readonly method: SurgeAllowedMethod;
  readonly url: string;
  readonly path: SurgeReadOnlyRoute;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly profile: ValidatedProfile;
}

export interface SurgeResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}

export interface SurgeTransport {
  execute(request: SurgeRequest, signal?: AbortSignal): Promise<SurgeResponse>;
}
