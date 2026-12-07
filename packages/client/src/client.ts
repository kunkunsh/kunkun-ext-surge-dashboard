import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  SURGE_ROUTE_CONTRACTS,
  assertAllowedSurgeRequest,
  isOptionalSurgeRoute,
  type ProfileInput,
  type SurgeReadOnlyRoute,
  type SurgeRouteQuery,
  type SurgeRouteResponse,
  type CaptureSessionsResponse,
  type DevicesResponse,
  type DnsResponse,
  type EventsResponse,
  type PoliciesResponse,
  type PolicyGroupSelectResponse,
  type PolicyGroupsResponse,
  type RequestsActiveResponse,
  type RequestsRecentResponse,
  type RulesResponse,
  type TrafficResponse,
  type TrafficSpeedResponse,
} from "@surge-dashboard/contract";
import {
  SessionKeyStore,
  SurgeError,
  redactSecrets,
  validateApiKey,
  validateProfile,
  type ValidatedProfile,
} from "@surge-dashboard/core";
import type { SurgeRequest, SurgeTransport } from "./transport.js";

export interface SurgeClientOptions {
  readonly profile: ProfileInput;
  readonly keyStore: SessionKeyStore;
  readonly transport: SurgeTransport;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

function buildSearchParams(
  query: Record<string, unknown> | undefined,
): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined) {
      params.set(k, String(v));
    }
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

export class SurgeClient {
  readonly profile: ValidatedProfile;
  readonly #keyStore: SessionKeyStore;
  readonly #transport: SurgeTransport;
  readonly #timeoutMs: number;
  readonly #maxResponseBytes: number;

  constructor(options: SurgeClientOptions) {
    this.profile = validateProfile(options.profile);
    this.#keyStore = options.keyStore;
    this.#transport = options.transport;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.#maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  async request<R extends SurgeReadOnlyRoute>(
    route: R,
    query?: SurgeRouteQuery<R>,
    signal?: AbortSignal,
  ): Promise<SurgeRouteResponse<R>> {
    const activeSecrets = this.#keyStore.getActiveSecrets();

    try {
      assertAllowedSurgeRequest("GET", route);

      const contract = SURGE_ROUTE_CONTRACTS[route];
      const parsedQuery = contract.query.safeParse(query ?? {});
      if (!parsedQuery.success) {
        throw new SurgeError(
          "INVALID_PROFILE",
          `Invalid query parameters for ${route}: ${parsedQuery.error.message}`,
        );
      }

      const rawKey = this.#keyStore.getKey(this.profile.id);
      if (rawKey === undefined) {
        throw new SurgeError(
          "UNAUTHORIZED",
          `No active session key for profile "${this.profile.id}"`,
        );
      }
      const validKey = validateApiKey(rawKey);

      const search = buildSearchParams(
        parsedQuery.data as Record<string, unknown>,
      );
      const url = `${this.profile.origin}${route}${search}`;

      const request: SurgeRequest = {
        method: "GET",
        url,
        path: route,
        headers: {
          "X-Key": validKey,
          Accept: "application/json",
        },
        timeoutMs: this.#timeoutMs,
        maxResponseBytes: this.#maxResponseBytes,
        profile: this.profile,
      };

      const response = await this.#transport.execute(request, signal);

      if (response.status >= 300 && response.status < 400) {
        throw new SurgeError(
          "REDIRECT_BLOCKED",
          `HTTP redirect (${response.status}) is forbidden`,
          { status: response.status },
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new SurgeError(
          "UNAUTHORIZED",
          `Surge HTTP API rejected credentials (${response.status})`,
          { status: response.status },
        );
      }

      if (response.status === 404 && isOptionalSurgeRoute(route)) {
        throw new SurgeError(
          "UNSUPPORTED_ENDPOINT",
          `Endpoint ${route} is not supported by this Surge version or platform`,
          { status: 404 },
        );
      }

      if (response.status < 200 || response.status >= 300) {
        throw new SurgeError(
          "NETWORK_ERROR",
          `Unexpected HTTP status ${response.status} from ${route}`,
          { status: response.status },
        );
      }

      let json: unknown;
      try {
        json = JSON.parse(response.bodyText);
      } catch (err) {
        throw new SurgeError(
          "NETWORK_ERROR",
          `Invalid JSON response from ${route}`,
          { cause: err },
        );
      }

      const validated = contract.response.safeParse(json);
      if (!validated.success) {
        throw new SurgeError(
          "NETWORK_ERROR",
          `Response from ${route} failed schema validation: ${validated.error.message}`,
        );
      }

      return validated.data as SurgeRouteResponse<R>;
    } catch (err) {
      throw redactSecrets(err, activeSecrets);
    }
  }

  getTrafficSpeed(signal?: AbortSignal): Promise<TrafficSpeedResponse> {
    return this.request("/v1/traffic/speed", {}, signal);
  }

  getPolicies(
    query?: SurgeRouteQuery<"/v1/policies">,
    signal?: AbortSignal,
  ): Promise<PoliciesResponse> {
    return this.request("/v1/policies", query, signal);
  }

  getCaptureSessions(
    query?: SurgeRouteQuery<"/v1/capture/sessions">,
    signal?: AbortSignal,
  ): Promise<CaptureSessionsResponse> {
    return this.request("/v1/capture/sessions", query, signal);
  }

  getRecentRequests(signal?: AbortSignal): Promise<RequestsRecentResponse> {
    return this.request("/v1/requests/recent", {}, signal);
  }

  getActiveRequests(signal?: AbortSignal): Promise<RequestsActiveResponse> {
    return this.request("/v1/requests/active", {}, signal);
  }

  getTraffic(signal?: AbortSignal): Promise<TrafficResponse> {
    return this.request("/v1/traffic", {}, signal);
  }

  getDevices(signal?: AbortSignal): Promise<DevicesResponse> {
    return this.request("/v1/devices", {}, signal);
  }

  getPolicyGroups(signal?: AbortSignal): Promise<PolicyGroupsResponse> {
    return this.request("/v1/policy_groups", {}, signal);
  }

  getPolicyGroupSelected(
    groupName: string,
    signal?: AbortSignal,
  ): Promise<PolicyGroupSelectResponse> {
    return this.request(
      "/v1/policy_groups/select",
      { group_name: groupName },
      signal,
    );
  }

  getRules(signal?: AbortSignal): Promise<RulesResponse> {
    return this.request("/v1/rules", {}, signal);
  }

  getDns(signal?: AbortSignal): Promise<DnsResponse> {
    return this.request("/v1/dns", {}, signal);
  }

  getEvents(signal?: AbortSignal): Promise<EventsResponse> {
    return this.request("/v1/events", {}, signal);
  }
}
