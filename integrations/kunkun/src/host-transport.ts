import type { SurgeRequest, SurgeResponse, SurgeTransport } from "@surge-dashboard/client";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  SurgeErrorCodeSchema,
  type ProfileScheme,
  type SurgeErrorCode,
  type SurgeReadOnlyRoute,
} from "@surge-dashboard/contract";
import {
  SurgeError,
  redactString,
  validateApiKey,
} from "@surge-dashboard/core";

const KUNKUN_FRAME_API_MODULE: string = "@kunkunsh/api/frame";
const X_KEY_QUERY_RE = /^x-?key$/i;
const MAX_HOST_TIMEOUT_MS = 5_000;

export interface ProfileNetworkRequest {
  readonly profile: {
    readonly id: string;
    readonly scheme: ProfileScheme;
    readonly host: string;
    readonly port: number;
    readonly allowInsecureRemoteHttp: boolean;
  };
  readonly method: "GET";
  readonly path: SurgeReadOnlyRoute;
  readonly query?: Readonly<Record<string, string | number | boolean>>;
  readonly headers: {
    readonly "X-Key": string;
  };
  readonly timeoutMs?: number;
}

export interface ProfileNetworkResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface KunkunProfileNetworkHost {
  readonly network: {
    profileRequest(request: ProfileNetworkRequest): Promise<ProfileNetworkResponse>;
  };
}

export interface KunkunHostConnection {
  readonly host: KunkunProfileNetworkHost;
}

export type ConnectHostFn = () => Promise<KunkunHostConnection>;

export interface KunkunFrameTransportOptions {
  readonly connectHost?: ConnectHostFn;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isKunkunHostConnection(value: unknown): value is KunkunHostConnection {
  if (!isRecord(value)) return false;
  const host = value["host"];
  if (!isRecord(host)) return false;
  const network = host["network"];
  if (!isRecord(network)) return false;
  return typeof network["profileRequest"] === "function";
}

export async function defaultConnectHost(): Promise<KunkunHostConnection> {
  let mod: unknown;
  try {
    mod = await import(/* @vite-ignore */ KUNKUN_FRAME_API_MODULE);
  } catch {
    throw new SurgeError(
      "NETWORK_ERROR",
      "Kunkun frame host API (@kunkunsh/api/frame) is unavailable in this environment",
    );
  }

  if (!isRecord(mod) || typeof mod["connectHost"] !== "function") {
    throw new SurgeError(
      "NETWORK_ERROR",
      "Kunkun frame host API does not export connectHost()",
    );
  }

  const rawConnection: unknown = await (
    mod["connectHost"] as () => Promise<unknown>
  )();

  if (!isKunkunHostConnection(rawConnection)) {
    throw new SurgeError(
      "NETWORK_ERROR",
      "Kunkun host connection does not expose host.network.profileRequest()",
    );
  }

  return rawConnection;
}

function extractSafeQuery(
  rawUrl: string,
): Record<string, string | number | boolean> | undefined {
  const parsed = new URL(rawUrl);
  const query: Record<string, string | number | boolean> = {};
  let count = 0;

  for (const [key, value] of parsed.searchParams.entries()) {
    if (X_KEY_QUERY_RE.test(key)) {
      throw new SurgeError(
        "INVALID_PROFILE",
        "Query parameters must not contain X-Key",
      );
    }
    query[key] = value;
    count += 1;
  }

  return count > 0 ? query : undefined;
}

function sanitizeResponseHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "set-cookie") continue;
    out[lower] = value;
  }
  return out;
}

function mapKunkunErrorToSurgeError(err: unknown, secrets: readonly string[]): SurgeError {
  if (err instanceof SurgeError) {
    return new SurgeError(
      err.code,
      redactString(err.message, secrets),
      err.status !== undefined ? { status: err.status } : undefined,
    );
  }

  let mappedCode: SurgeErrorCode = "NETWORK_ERROR";
  let rawMessage = "Kunkun host network request failed";
  let status: number | undefined;

  if (isRecord(err)) {
    if (typeof err["message"] === "string" && err["message"].length > 0) {
      rawMessage = err["message"];
    }
    const details = err["details"];
    if (isRecord(details)) {
      const parsedCode = SurgeErrorCodeSchema.safeParse(details["surgeErrorCode"]);
      if (parsedCode.success) mappedCode = parsedCode.data;
      if (typeof details["status"] === "number") status = details["status"];
    } else if (err["code"] === "PERMISSION_DENIED") {
      mappedCode = "FORBIDDEN_HOST";
    } else if (err["code"] === "INVALID_INPUT") {
      mappedCode = "INVALID_PROFILE";
    } else if (err["code"] === "TIMEOUT") {
      mappedCode = "TIMEOUT";
    }
    if (err["name"] === "AbortError") mappedCode = "TIMEOUT";
  } else if (typeof err === "string" && err.length > 0) {
    rawMessage = err;
  }

  return new SurgeError(
    mappedCode,
    redactString(rawMessage, secrets),
    status !== undefined ? { status } : undefined,
  );
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new SurgeError("TIMEOUT", "Request aborted"));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SurgeError("TIMEOUT", "Request aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export function createKunkunFrameTransport(
  options: KunkunFrameTransportOptions = {},
): SurgeTransport {
  const connect = options.connectHost ?? defaultConnectHost;
  let connectionPromise: Promise<KunkunHostConnection> | null = null;

  const getConnection = (): Promise<KunkunHostConnection> => {
    if (!connectionPromise) {
      connectionPromise = connect().catch((err: unknown) => {
        connectionPromise = null;
        throw err;
      });
    }
    return connectionPromise;
  };

  return {
    async execute(
      request: SurgeRequest,
      signal?: AbortSignal,
    ): Promise<SurgeResponse> {
      if (signal?.aborted) {
        throw new SurgeError("TIMEOUT", "Request aborted");
      }

      const rawKey = request.headers["X-Key"] ?? request.headers["x-key"];
      if (typeof rawKey !== "string" || rawKey.length === 0) {
        throw new SurgeError("UNAUTHORIZED", "Missing X-Key header");
      }
      const validKey = validateApiKey(rawKey);
      const activeSecrets = [validKey];

      try {
        const query = extractSafeQuery(request.url);
        const clampedTimeout = Math.min(
          Math.max(1, Math.trunc(request.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS)),
          MAX_HOST_TIMEOUT_MS,
        );

        const payload: ProfileNetworkRequest = {
          profile: {
            id: request.profile.id,
            scheme: request.profile.scheme,
            host: request.profile.canonicalHost,
            port: request.profile.port,
            allowInsecureRemoteHttp: request.profile.allowInsecureRemoteHttp,
          },
          method: "GET",
          path: request.path,
          ...(query !== undefined ? { query } : {}),
          headers: {
            "X-Key": validKey,
          },
          timeoutMs: clampedTimeout,
        };

        const connection = await raceWithAbort(getConnection(), signal);
        const response = await raceWithAbort(
          connection.host.network.profileRequest(payload),
          signal,
        );

        if (response.status >= 300 && response.status < 400) {
          throw new SurgeError(
            "REDIRECT_BLOCKED",
            `HTTP redirect (${response.status}) blocked`,
            { status: response.status },
          );
        }

        const byteLength = new TextEncoder().encode(response.body).byteLength;
        if (byteLength > request.maxResponseBytes) {
          throw new SurgeError(
            "PAYLOAD_TOO_LARGE",
            `Response body (${byteLength} bytes) exceeds ${request.maxResponseBytes} byte limit`,
          );
        }

        return {
          status: response.status,
          headers: sanitizeResponseHeaders(response.headers),
          bodyText: response.body,
        };
      } catch (err: unknown) {
        throw mapKunkunErrorToSurgeError(err, activeSecrets);
      }
    },
  };
}
