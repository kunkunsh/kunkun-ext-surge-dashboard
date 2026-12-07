import { describe, expect, it } from "vitest";
import {
  CONTRACT_VERSION,
  ProfileSchema,
  SURGE_ERROR_CODES,
  SURGE_READ_ONLY_ROUTES,
  SURGE_ROUTE_CONTRACTS,
  assertAllowedSurgeRequest,
  isAllowedSurgeRoute,
  type SurgeReadOnlyRoute,
} from "../src/index.js";

describe("@surge-dashboard/contract", () => {
  it("exposes contract version and closed error code union", () => {
    expect(CONTRACT_VERSION).toBe("1.0.0");
    expect(SURGE_ERROR_CODES).toEqual([
      "UNAUTHORIZED",
      "FORBIDDEN_HOST",
      "REDIRECT_BLOCKED",
      "TIMEOUT",
      "PAYLOAD_TOO_LARGE",
      "UNSUPPORTED_ENDPOINT",
      "NETWORK_ERROR",
      "INVALID_PROFILE",
    ]);
  });

  it("validates non-secret ProfileSchema and rejects secret fields", () => {
    const valid = ProfileSchema.parse({
      id: "local-mac",
      label: "Local Mac",
      scheme: "http",
      host: "127.0.0.1",
      port: 6171,
    });
    expect(valid.allowInsecureRemoteHttp).toBe(false);

    expect(() =>
      ProfileSchema.parse({
        id: "bad",
        label: "Bad",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        key: "secret-key",
      }),
    ).toThrow();

    expect(() =>
      ProfileSchema.parse({
        id: "bad2",
        label: "Bad 2",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        token: "secret-token",
      }),
    ).toThrow();

    expect(() =>
      ProfileSchema.parse({
        id: "bad3",
        label: "Bad 3",
        scheme: "ftp",
        host: "127.0.0.1",
        port: 6171,
      }),
    ).toThrow();

    expect(() =>
      ProfileSchema.parse({
        id: "bad4",
        label: "Bad 4",
        scheme: "http",
        host: "127.0.0.1",
        port: 70000,
      }),
    ).toThrow();
  });

  it("parses strict schemas for documented Surge endpoints", () => {
    const speed = SURGE_ROUTE_CONTRACTS["/v1/traffic/speed"].response.parse({
      in: 1024,
      out: 512,
      downloadSpeedHistory: [100, 200, 1024],
      uploadSpeedHistory: [50, 100, 512],
    });
    expect(speed.in).toBe(1024);

    // Strict schema rejects unexpected properties
    expect(() =>
      SURGE_ROUTE_CONTRACTS["/v1/traffic/speed"].response.parse({
        in: 1024,
        out: 512,
        downloadSpeedHistory: [],
        uploadSpeedHistory: [],
        extra: true,
      }),
    ).toThrow();

    const policies = SURGE_ROUTE_CONTRACTS["/v1/policies"].response.parse({
      proxies: ["DIRECT", "ProxyA"],
      "policy-groups": ["Auto", "Select"],
      "external-policies": [
        { name: "Ext1", group: "Auto", identifier: "ext-1" },
      ],
    });
    expect(policies.proxies).toContain("ProxyA");

    const sessions = SURGE_ROUTE_CONTRACTS["/v1/capture/sessions"].response.parse({
      sessions: [
        {
          name: "Session 1",
          active: false,
          createdDate: 1700000000,
          requestCount: 42,
          size: 4096,
        },
      ],
    });
    expect(sessions.sessions[0]?.requestCount).toBe(42);
  });

  it("parses tolerant schemas for undocumented Surge endpoints", () => {
    expect(
      SURGE_ROUTE_CONTRACTS["/v1/requests/recent"].response.parse({
        requests: [{ id: 1, URL: "https://example.com", method: "GET" }],
      }).requests,
    ).toHaveLength(1);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/requests/active"].response.parse({
        requests: [],
      }).requests,
    ).toEqual([]);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/traffic"].response.parse({
        startTime: 1700000000,
        connector: { DIRECT: { in: 10, out: 20, testBytes: 0 } },
      }).startTime,
    ).toBe(1700000000);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/devices"].response.parse({
        devices: [{ name: "MacBook Pro" }],
      }).devices,
    ).toHaveLength(1);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/policy_groups"].response.parse({
        Auto: [{ name: "ProxyA" }],
      }),
    ).toHaveProperty("Auto");

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/policy_groups/select"].response.parse({
        policy: "ProxyA",
      }).policy,
    ).toBe("ProxyA");

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/rules"].response.parse({
        rules: ["FINAL,DIRECT"],
        available: true,
      }).available,
    ).toBe(true);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/dns"].response.parse({
        dnsCache: [{ domain: "example.com" }],
      }).dnsCache,
    ).toHaveLength(1);

    expect(
      SURGE_ROUTE_CONTRACTS["/v1/events"].response.parse({
        events: [{ identifier: "ev-1" }],
      }).events,
    ).toHaveLength(1);
  });

  it("enforces closed read-only GET route allowlist at compile time and runtime", () => {
    expect(SURGE_READ_ONLY_ROUTES).toHaveLength(12);

    // Compile-time check: mutating routes are not assignable to SurgeReadOnlyRoute
    // @ts-expect-error POST /v1/dns/flush is not in SurgeReadOnlyRoute
    const disallowed1: SurgeReadOnlyRoute = "/v1/dns/flush";
    // @ts-expect-error POST /v1/test/dns_delay is not in SurgeReadOnlyRoute
    const disallowed2: SurgeReadOnlyRoute = "/v1/test/dns_delay";
    // @ts-expect-error POST /v1/requests/kill is not in SurgeReadOnlyRoute
    const disallowed3: SurgeReadOnlyRoute = "/v1/requests/kill";
    void disallowed1;
    void disallowed2;
    void disallowed3;

    expect(isAllowedSurgeRoute("/v1/policy_groups/select")).toBe(true);
    expect(isAllowedSurgeRoute("/v1/dns/flush")).toBe(false);
    expect(isAllowedSurgeRoute("/v1/test/dns_delay")).toBe(false);
    expect(isAllowedSurgeRoute("/v1/requests/kill")).toBe(false);

    expect(() => assertAllowedSurgeRequest("POST", "/v1/policy_groups/select")).toThrow();
    expect(() => assertAllowedSurgeRequest("POST", "/v1/dns/flush")).toThrow();
    expect(() => assertAllowedSurgeRequest("POST", "/v1/test/dns_delay")).toThrow();
    expect(() => assertAllowedSurgeRequest("POST", "/v1/requests/kill")).toThrow();
    expect(() => assertAllowedSurgeRequest("POST", "/v1/devices")).toThrow();
    expect(() => assertAllowedSurgeRequest("GET", "/v1/dns/flush")).toThrow();
    expect(() => assertAllowedSurgeRequest("GET", "/v1/traffic/speed")).not.toThrow();
  });
});
