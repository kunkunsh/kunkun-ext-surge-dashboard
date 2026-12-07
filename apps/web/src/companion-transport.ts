import {
  SURGE_ERROR_CODES,
  type SurgeErrorCode,
} from "@surge-dashboard/contract";
import { SurgeError } from "@surge-dashboard/core";
import {
  createFetchSurgeTransport,
  type FetchLike,
  type SurgeRequest,
  type SurgeResponse,
  type SurgeTransport,
} from "@surge-dashboard/client";

export interface CompanionProxyTransportOptions {
  readonly proxyOrigin: string;
  readonly token: string;
  readonly fetchImpl?: FetchLike;
}

const ERROR_CODE_SET = new Set<string>(SURGE_ERROR_CODES);
const LOOPBACK_PROXY_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * Validates that a Companion Proxy URL is strictly an http:// loopback origin
 * (127.0.0.1, ::1, or localhost) with no userinfo, path, query, or fragment.
 */
export function validateLoopbackProxyOrigin(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SurgeError(
      "INVALID_PROFILE",
      "Companion Proxy URL must be a valid http:// loopback URL (e.g. http://127.0.0.1:6179)",
    );
  }

  if (parsed.protocol !== "http:") {
    throw new SurgeError(
      "INVALID_PROFILE",
      "Companion Proxy URL must use http:// on loopback",
    );
  }
  if (parsed.username || parsed.password) {
    throw new SurgeError(
      "INVALID_PROFILE",
      "Companion Proxy URL must not contain userinfo",
    );
  }
  if (
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new SurgeError(
      "INVALID_PROFILE",
      "Companion Proxy URL must be a bare origin without path, query, or hash",
    );
  }

  const normalizedHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!LOOPBACK_PROXY_HOSTS.has(normalizedHost)) {
    throw new SurgeError(
      "FORBIDDEN_HOST",
      `Companion Proxy URL must target loopback (127.0.0.1, ::1, or localhost); got "${parsed.hostname}"`,
    );
  }

  return parsed.origin;
}

export function createCompanionProxyTransport(
  options: CompanionProxyTransportOptions,
): SurgeTransport {
  const baseFetch = createFetchSurgeTransport(options.fetchImpl);
  const normalizedProxyOrigin = validateLoopbackProxyOrigin(options.proxyOrigin);

  return {
    async execute(
      request: SurgeRequest,
      signal?: AbortSignal,
    ): Promise<SurgeResponse> {
      const targetUrl = new URL(request.url);
      const proxyUrl = `${normalizedProxyOrigin}${targetUrl.pathname}${targetUrl.search}`;

      const proxiedRequest: SurgeRequest = {
        ...request,
        url: proxyUrl,
        headers: {
          ...request.headers,
          "X-Companion-Token": options.token,
          "X-Surge-Target-Scheme": request.profile.scheme,
          "X-Surge-Target-Host": request.profile.canonicalHost,
          "X-Surge-Target-Port": String(request.profile.port),
          "X-Surge-Allow-Insecure-Http": String(
            request.profile.allowInsecureRemoteHttp,
          ),
        },
      };

      const res = await baseFetch.execute(proxiedRequest, signal);

      if (res.status >= 400) {
        try {
          const parsed = JSON.parse(res.bodyText) as {
            code?: unknown;
            message?: unknown;
          };
          if (
            typeof parsed.code === "string" &&
            ERROR_CODE_SET.has(parsed.code) &&
            typeof parsed.message === "string"
          ) {
            if (
              parsed.code !== "UNAUTHORIZED" &&
              parsed.code !== "UNSUPPORTED_ENDPOINT"
            ) {
              throw new SurgeError(
                parsed.code as SurgeErrorCode,
                parsed.message,
              );
            }
          }
        } catch (err) {
          if (err instanceof SurgeError) throw err;
        }
      }

      return res;
    },
  };
}
