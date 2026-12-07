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

export function createCompanionProxyTransport(
  options: CompanionProxyTransportOptions,
): SurgeTransport {
  const baseFetch = createFetchSurgeTransport(options.fetchImpl);
  const normalizedProxyOrigin = new URL(options.proxyOrigin).origin;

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
