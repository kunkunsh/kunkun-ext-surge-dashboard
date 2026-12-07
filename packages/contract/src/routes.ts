import { z } from "zod";
import {
  CaptureSessionsResponseSchema,
  DevicesResponseSchema,
  DnsResponseSchema,
  EventsResponseSchema,
  PoliciesResponseSchema,
  PolicyGroupSelectResponseSchema,
  PolicyGroupsResponseSchema,
  RequestsActiveResponseSchema,
  RequestsRecentResponseSchema,
  RulesResponseSchema,
  TrafficResponseSchema,
  TrafficSpeedResponseSchema,
} from "./schemas.js";

export const SURGE_ALLOWED_METHOD = "GET" as const;
export type SurgeAllowedMethod = typeof SURGE_ALLOWED_METHOD;

export const SURGE_READ_ONLY_ROUTES = [
  "/v1/traffic/speed",
  "/v1/policies",
  "/v1/capture/sessions",
  "/v1/requests/recent",
  "/v1/requests/active",
  "/v1/traffic",
  "/v1/devices",
  "/v1/policy_groups",
  "/v1/policy_groups/select",
  "/v1/rules",
  "/v1/dns",
  "/v1/events",
] as const;

export const SurgeReadOnlyRouteSchema = z.enum(SURGE_READ_ONLY_ROUTES);
export type SurgeReadOnlyRoute = z.infer<typeof SurgeReadOnlyRouteSchema>;

/**
 * Endpoints that may legitimately return 404 on older Surge versions or Surge iOS
 * and must map to UNSUPPORTED_ENDPOINT.
 */
export const SURGE_OPTIONAL_ROUTES = [
  "/v1/traffic/speed",
  "/v1/capture/sessions",
  "/v1/devices",
] as const;

export type SurgeOptionalRoute = (typeof SURGE_OPTIONAL_ROUTES)[number];

export const EmptyQuerySchema = z.object({}).strict();
export const PoliciesQuerySchema = z
  .object({
    include_external: z.boolean().optional(),
  })
  .strict();
export const CaptureSessionsQuerySchema = z
  .object({
    include_size: z.boolean().optional(),
  })
  .strict();
export const PolicyGroupSelectQuerySchema = z
  .object({
    group_name: z.string().min(1),
  })
  .strict();

export const SURGE_ROUTE_CONTRACTS = {
  "/v1/traffic/speed": {
    method: "GET",
    optional: true,
    query: EmptyQuerySchema,
    response: TrafficSpeedResponseSchema,
  },
  "/v1/policies": {
    method: "GET",
    optional: false,
    query: PoliciesQuerySchema,
    response: PoliciesResponseSchema,
  },
  "/v1/capture/sessions": {
    method: "GET",
    optional: true,
    query: CaptureSessionsQuerySchema,
    response: CaptureSessionsResponseSchema,
  },
  "/v1/requests/recent": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: RequestsRecentResponseSchema,
  },
  "/v1/requests/active": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: RequestsActiveResponseSchema,
  },
  "/v1/traffic": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: TrafficResponseSchema,
  },
  "/v1/devices": {
    method: "GET",
    optional: true,
    query: EmptyQuerySchema,
    response: DevicesResponseSchema,
  },
  "/v1/policy_groups": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: PolicyGroupsResponseSchema,
  },
  "/v1/policy_groups/select": {
    method: "GET",
    optional: false,
    query: PolicyGroupSelectQuerySchema,
    response: PolicyGroupSelectResponseSchema,
  },
  "/v1/rules": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: RulesResponseSchema,
  },
  "/v1/dns": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: DnsResponseSchema,
  },
  "/v1/events": {
    method: "GET",
    optional: false,
    query: EmptyQuerySchema,
    response: EventsResponseSchema,
  },
} as const;

export type SurgeRouteContracts = typeof SURGE_ROUTE_CONTRACTS;
export type SurgeRouteQuery<R extends SurgeReadOnlyRoute> = z.input<
  SurgeRouteContracts[R]["query"]
>;
export type SurgeRouteResponse<R extends SurgeReadOnlyRoute> = z.infer<
  SurgeRouteContracts[R]["response"]
>;

const ALLOWED_ROUTE_SET: ReadonlySet<string> = new Set(SURGE_READ_ONLY_ROUTES);
const OPTIONAL_ROUTE_SET: ReadonlySet<string> = new Set(SURGE_OPTIONAL_ROUTES);

export function isAllowedSurgeMethod(method: string): method is SurgeAllowedMethod {
  return method === SURGE_ALLOWED_METHOD;
}

export function isAllowedSurgeRoute(path: string): path is SurgeReadOnlyRoute {
  return ALLOWED_ROUTE_SET.has(path);
}

export function isOptionalSurgeRoute(path: SurgeReadOnlyRoute): path is SurgeOptionalRoute {
  return OPTIONAL_ROUTE_SET.has(path);
}

export function assertAllowedSurgeRequest(
  method: string,
  path: string,
): asserts path is SurgeReadOnlyRoute {
  if (!isAllowedSurgeMethod(method)) {
    throw new Error(
      `Disallowed HTTP method "${method}": only GET is permitted on v1 read-only Surge routes`,
    );
  }
  if (!isAllowedSurgeRoute(path)) {
    throw new Error(
      `Disallowed Surge route "${path}": route is not in the v1 read-only allowlist`,
    );
  }
}
