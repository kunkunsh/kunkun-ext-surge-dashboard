import { RPCChannel, iframeChildTransport, type RPCMessage, type Transport } from "kkrpc/browser";
import type { SurgeRequest, SurgeResponse, SurgeTransport } from "@surge-dashboard/client";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  SurgeErrorCodeSchema,
  type ProfileScheme,
  type SurgeErrorCode,
  type SurgeReadOnlyRoute,
} from "@surge-dashboard/contract";
import { SurgeError, redactString, validateApiKey } from "@surge-dashboard/core";

const X_KEY_QUERY_RE = /^x-?key$/i;
const FORBIDDEN_QUERY_KEYS = new Set(["__proto__", "constructor", "prototype"]);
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
  readonly headers: { readonly "X-Key": string };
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

interface KunkunShellRemoteApi {
  readonly network: KunkunProfileNetworkHost["network"];
  readonly frame?: {
    hello?: (range: { min: number; max: number }) => Promise<{ version?: number; protocolVersion?: number } | number>;
    getSurface?: () => Promise<unknown>;
    getTheme?: () => Promise<unknown>;
    ready?: () => Promise<void>;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function resolveParentOrigin(): string {
  const loc = globalThis.location as { ancestorOrigins?: { length: number; [i: number]: string } } | undefined;
  const ancestor = loc?.ancestorOrigins && loc.ancestorOrigins.length > 0 ? loc.ancestorOrigins[0] : undefined;
  const candidate = ancestor ?? (typeof document !== "undefined" ? document.referrer : "");
  if (!candidate || candidate === "null") {
    throw new SurgeError("FORBIDDEN_HOST", "Missing parent origin for Kunkun frame");
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new SurgeError("FORBIDDEN_HOST", "Invalid parent origin for Kunkun frame");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SurgeError("FORBIDDEN_HOST", "Untrusted parent origin protocol for Kunkun frame");
  }
  return parsed.origin;
}

export async function defaultConnectHost(
  options?: { readonly transport?: Transport<RPCMessage> },
): Promise<KunkunHostConnection> {
  const transport = options?.transport ?? iframeChildTransport({ targetOrigin: resolveParentOrigin() });
  const noop = () => {};
  const frameApi = {
    onThemeChange: noop,
    onServiceDependenciesChange: noop,
    onKunkunEvent: noop,
    onSurfaceChange: noop,
    probeDragRegion: () => null,
  };
  const channel = new RPCChannel<typeof frameApi, KunkunShellRemoteApi>(transport, { expose: frameApi });
  const remote = channel.getAPI();

  let protocolVersion = 1;
  try {
    const helloResult = await remote.frame?.hello?.({ min: 1, max: 4 });
    if (typeof helloResult === "number") protocolVersion = helloResult;
    else if (isRecord(helloResult)) {
      if (typeof helloResult["version"] === "number") protocolVersion = helloResult["version"];
      else if (typeof helloResult["protocolVersion"] === "number") protocolVersion = helloResult["protocolVersion"];
    }
  } catch {
    protocolVersion = 1;
  }

  if (protocolVersion >= 3) {
    try { await remote.frame?.getSurface?.(); } catch { /* optional */ }
    try { await remote.frame?.getTheme?.(); } catch { /* optional */ }
  }
  try { await remote.frame?.ready?.(); } catch { /* optional */ }

  return { host: { network: remote.network } };
}

export function extractSafeQuery(rawUrl: string): Record<string, string | number | boolean> | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SurgeError("INVALID_PROFILE", "Invalid request URL");
  }
  const query = Object.create(null) as Record<string, string | number | boolean>;
  let count = 0;
  for (const [key, value] of parsed.searchParams.entries()) {
    if (X_KEY_QUERY_RE.test(key)) {
      throw new SurgeError("INVALID_PROFILE", "Query parameters must not contain X-Key");
    }
    if (FORBIDDEN_QUERY_KEYS.has(key)) continue;
    query[key] = value;
    count += 1;
  }
  return count > 0 ? query : undefined;
}

function sanitizeResponseHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower !== "set-cookie") out[lower] = value;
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
    if (typeof err["message"] === "string" && err["message"].length > 0) rawMessage = err["message"];
    const details = err["details"];
    if (isRecord(details)) {
      const parsedCode = SurgeErrorCodeSchema.safeParse(details["surgeErrorCode"]);
      if (parsedCode.success) mappedCode = parsedCode.data;
      if (typeof details["status"] === "number") status = details["status"];
    } else if (err["code"] === "PERMISSION_DENIED") mappedCode = "FORBIDDEN_HOST";
    else if (err["code"] === "INVALID_INPUT") mappedCode = "INVALID_PROFILE";
    else if (err["code"] === "TIMEOUT") mappedCode = "TIMEOUT";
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
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (err: unknown) => { signal.removeEventListener("abort", onAbort); reject(err); },
    );
  });
}

export function createKunkunFrameTransport(options: KunkunFrameTransportOptions = {}): SurgeTransport {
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
    async execute(request: SurgeRequest, signal?: AbortSignal): Promise<SurgeResponse> {
      if (signal?.aborted) throw new SurgeError("TIMEOUT", "Request aborted");
      const rawKey = request.headers["X-Key"] ?? request.headers["x-key"];
      if (typeof rawKey !== "string" || rawKey.length === 0) {
        throw new SurgeError("UNAUTHORIZED", "Missing X-Key header");
      }
      const validKey = validateApiKey(rawKey);
      const activeSecrets = [validKey];

      try {
        const query = extractSafeQuery(request.url);
        const rawTimeout =
          typeof request.timeoutMs === "number" && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
            ? Math.trunc(request.timeoutMs)
            : DEFAULT_REQUEST_TIMEOUT_MS;
        const clampedTimeout = Math.min(Math.max(1, rawTimeout), MAX_HOST_TIMEOUT_MS);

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
          headers: { "X-Key": validKey },
          timeoutMs: clampedTimeout,
        };

        const connection = await raceWithAbort(getConnection(), signal);
        const response = await raceWithAbort(connection.host.network.profileRequest(payload), signal);
        if (response.status >= 300 && response.status < 400) {
          throw new SurgeError("REDIRECT_BLOCKED", `HTTP redirect (${response.status}) blocked`, {
            status: response.status,
          });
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
