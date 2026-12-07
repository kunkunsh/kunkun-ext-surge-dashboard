import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  MAX_RESPONSE_BYTES,
  type SurgeReadOnlyRoute,
} from "@surge-dashboard/contract";
import { SessionKeyStore, SurgeError } from "@surge-dashboard/core";
import {
  SurgeClient,
  createFetchSurgeTransport,
  type SurgeRequest,
  type SurgeTransport,
} from "../src/index.js";
import { createNodePinnedSurgeTransport } from "../src/node-transport.js";

function createTestSetup() {
  const keyStore = new SessionKeyStore();
  keyStore.setKey("local", "test-secret-key-xyz");
  const profile = {
    id: "local",
    label: "Local Surge",
    scheme: "http" as const,
    host: "127.0.0.1",
    port: 6171,
  };
  return { keyStore, profile };
}

describe("@surge-dashboard/client", () => {
  it("fetches and validates all 12 read-only endpoints and passes X-Key only in headers", async () => {
    const { keyStore, profile } = createTestSetup();
    const seenRequests: SurgeRequest[] = [];

    const fixtures: Record<SurgeReadOnlyRoute, unknown> = {
      "/v1/traffic/speed": {
        in: 1200,
        out: 300,
        downloadSpeedHistory: [100, 1200],
        uploadSpeedHistory: [50, 300],
      },
      "/v1/policies": {
        proxies: ["DIRECT", "ProxyA"],
        "policy-groups": ["Auto"],
      },
      "/v1/capture/sessions": {
        sessions: [
          {
            name: "Capture-1",
            active: false,
            createdDate: 1700000000,
            requestCount: 10,
          },
        ],
      },
      "/v1/requests/recent": { requests: [{ id: 1, URL: "https://example.com" }] },
      "/v1/requests/active": { requests: [{ id: 2, URL: "https://example.org" }] },
      "/v1/traffic": { startTime: 1700000000 },
      "/v1/devices": { devices: [{ name: "MacBook" }] },
      "/v1/policy_groups": { Auto: [{ name: "ProxyA" }] },
      "/v1/policy_groups/select": { policy: "ProxyA" },
      "/v1/rules": { rules: ["FINAL,DIRECT"], available: true },
      "/v1/dns": { dnsCache: [{ domain: "example.com" }] },
      "/v1/events": { events: [{ identifier: "ev-1" }] },
    };

    const transport: SurgeTransport = {
      async execute(req) {
        seenRequests.push(req);
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          bodyText: JSON.stringify(fixtures[req.path]),
        };
      },
    };

    const client = new SurgeClient({ profile, keyStore, transport });

    expect((await client.getTrafficSpeed()).in).toBe(1200);
    expect((await client.getPolicies()).proxies).toContain("ProxyA");
    expect((await client.getCaptureSessions()).sessions).toHaveLength(1);
    expect((await client.getRecentRequests()).requests).toHaveLength(1);
    expect((await client.getActiveRequests()).requests).toHaveLength(1);
    expect((await client.getTraffic()).startTime).toBe(1700000000);
    expect((await client.getDevices()).devices).toHaveLength(1);
    expect(await client.getPolicyGroups()).toHaveProperty("Auto");
    expect((await client.getPolicyGroupSelected("Auto")).policy).toBe("ProxyA");
    expect((await client.getRules()).available).toBe(true);
    expect((await client.getDns()).dnsCache).toHaveLength(1);
    expect((await client.getEvents()).events).toHaveLength(1);

    expect(seenRequests).toHaveLength(12);
    for (const req of seenRequests) {
      expect(req.method).toBe("GET");
      expect(req.headers["X-Key"]).toBe("test-secret-key-xyz");
      expect(req.url).not.toContain("test-secret-key-xyz");
      expect(req.url.toLowerCase()).not.toContain("x-key=");
    }
  });

  it("maps 404 on optional/Mac-only endpoints to UNSUPPORTED_ENDPOINT and 401/403 to UNAUTHORIZED", async () => {
    const { keyStore, profile } = createTestSetup();

    const transport404: SurgeTransport = {
      async execute() {
        return { status: 404, headers: {}, bodyText: "{}" };
      },
    };
    const client404 = new SurgeClient({ profile, keyStore, transport: transport404 });

    for (const call of [
      () => client404.getTrafficSpeed(),
      () => client404.getCaptureSessions(),
      () => client404.getDevices(),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "UNSUPPORTED_ENDPOINT" });
    }

    const transport401: SurgeTransport = {
      async execute() {
        return { status: 401, headers: {}, bodyText: "{}" };
      },
    };
    const client401 = new SurgeClient({ profile, keyStore, transport: transport401 });
    await expect(client401.getTraffic()).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const transport403: SurgeTransport = {
      async execute() {
        return { status: 403, headers: {}, bodyText: "{}" };
      },
    };
    const client403 = new SurgeClient({ profile, keyStore, transport: transport403 });
    await expect(client403.getTraffic()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects non-allowlisted or mutating routes at compile time and runtime, and redacts secrets in errors", async () => {
    const { keyStore, profile } = createTestSetup();
    const transport: SurgeTransport = {
      async execute() {
        const inner = new Error("Leak X-Key: test-secret-key-xyz");
        throw new Error("Failed with test-secret-key-xyz", { cause: inner });
      },
    };
    const client = new SurgeClient({ profile, keyStore, transport });

    // @ts-expect-error /v1/dns/flush is not in SurgeReadOnlyRoute
    await expect(client.request("/v1/dns/flush")).rejects.toThrow(/Disallowed Surge route/);

    try {
      await client.getTraffic();
      expect.unreachable("should have thrown");
    } catch (err) {
      const e = err as Error;
      expect(e.message).not.toContain("test-secret-key-xyz");
      expect(e.stack).not.toContain("test-secret-key-xyz");
      expect((e.cause as Error).message).not.toContain("test-secret-key-xyz");
    }
  });

  it("createFetchSurgeTransport blocks 3xx redirects, >5MB payloads, and timeouts", async () => {
    const { keyStore, profile } = createTestSetup();

    for (const status of [301, 302, 307, 308]) {
      const transport = createFetchSurgeTransport(async () => {
        return new Response(null, {
          status,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      });
      const client = new SurgeClient({ profile, keyStore, transport });
      await expect(client.getTraffic()).rejects.toMatchObject({
        code: "REDIRECT_BLOCKED",
      });
    }

    // Payload > 5 MB via streaming chunks
    const oversizeTransport = createFetchSurgeTransport(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(MAX_RESPONSE_BYTES + 1));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    });
    const oversizeClient = new SurgeClient({
      profile,
      keyStore,
      transport: oversizeTransport,
    });
    await expect(oversizeClient.getTraffic()).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });

    // Timeout
    const slowTransport = createFetchSurgeTransport(async (_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });
    const slowClient = new SurgeClient({
      profile,
      keyStore,
      transport: slowTransport,
      timeoutMs: 30,
    });
    await expect(slowClient.getTraffic()).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });

  it("createNodePinnedSurgeTransport enforces redirects, 5MB limit, and DNS rebinding pinning against real HTTP server", async () => {
    let mode: "ok" | "redirect" | "oversize" | "slow-drip" = "ok";
    let dripInterval: ReturnType<typeof setInterval> | undefined;

    const server = http.createServer((req, res) => {
      if (mode === "redirect") {
        res.writeHead(302, { Location: "http://169.254.169.254/" });
        res.end();
        return;
      }
      if (mode === "oversize") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write(Buffer.alloc(MAX_RESPONSE_BYTES + 64, 0x61));
        res.end();
        return;
      }
      if (mode === "slow-drip") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write("{");
        dripInterval = setInterval(() => {
          if (!res.destroyed) {
            res.write(" ");
          }
        }, 20);
        res.on("close", () => {
          if (dripInterval) {
            clearInterval(dripInterval);
            dripInterval = undefined;
          }
        });
        return;
      }
      expect(req.headers["x-key"]).toBe("test-secret-key-xyz");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          in: 100,
          out: 50,
          downloadSpeedHistory: [100],
          uploadSpeedHistory: [50],
        }),
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const keyStore = new SessionKeyStore();
      keyStore.setKey("node-test", "test-secret-key-xyz");
      keyStore.setKey("rebind-test", "test-secret-key-xyz");

      const transport = createNodePinnedSurgeTransport();
      const client = new SurgeClient({
        profile: {
          id: "node-test",
          label: "Node Test",
          scheme: "http",
          host: "127.0.0.1",
          port,
        },
        keyStore,
        transport,
      });

      const speed = await client.getTrafficSpeed();
      expect(speed.in).toBe(100);

      mode = "redirect";
      await expect(client.getTrafficSpeed()).rejects.toMatchObject({
        code: "REDIRECT_BLOCKED",
      });

      mode = "oversize";
      await expect(client.getTrafficSpeed()).rejects.toMatchObject({
        code: "PAYLOAD_TOO_LARGE",
      });

      // P2-1: slow-drip streaming response still hits total wall-clock timeoutMs
      mode = "slow-drip";
      const slowDripClient = new SurgeClient({
        profile: {
          id: "slow-drip",
          label: "Slow Drip",
          scheme: "http",
          host: "127.0.0.1",
          port,
        },
        keyStore,
        transport,
        timeoutMs: 80,
      });
      keyStore.setKey("slow-drip", "test-secret-key-xyz");
      await expect(slowDripClient.getTrafficSpeed()).rejects.toMatchObject({
        code: "TIMEOUT",
      });

      // P2-2: editing a profile's host/port/scheme with the same profile.id does not reuse stale pin
      mode = "ok";
      keyStore.setKey("editable-profile", "test-secret-key-xyz");
      const lanFirstClient = new SurgeClient({
        profile: {
          id: "editable-profile",
          label: "Editable",
          scheme: "http",
          host: "10.255.255.1",
          port,
          allowInsecureRemoteHttp: true,
        },
        keyStore,
        transport,
        timeoutMs: 50,
      });
      await expect(lanFirstClient.getTrafficSpeed()).rejects.toMatchObject({
        code: "TIMEOUT",
      });
      const editedLoopbackClient = new SurgeClient({
        profile: {
          id: "editable-profile",
          label: "Editable",
          scheme: "http",
          host: "127.0.0.1",
          port,
        },
        keyStore,
        transport,
      });
      expect((await editedLoopbackClient.getTrafficSpeed()).in).toBe(100);

      // P3-2: multi-IP lookup returns all validated pinnedIps so autoSelectFamily can fall back
      keyStore.setKey("multi-ip", "test-secret-key-xyz");
      const multiIpTransport = createNodePinnedSurgeTransport({
        resolveDns: async () => [
          { address: "::1", family: 6 },
          { address: "127.0.0.1", family: 4 },
        ],
      });
      const multiIpClient = new SurgeClient({
        profile: {
          id: "multi-ip",
          label: "Multi IP",
          scheme: "http",
          host: "multi.example.local",
          port,
          allowInsecureRemoteHttp: true,
        },
        keyStore,
        transport: multiIpTransport,
      });
      expect((await multiIpClient.getTrafficSpeed()).in).toBe(100);

      // DNS rebinding negative control: public -> loopback rejected at connect time
      let dnsPhase = 0;
      const rebindTransport = createNodePinnedSurgeTransport({
        resolveDns: async () => {
          dnsPhase++;
          if (dnsPhase === 1) {
            return [{ address: "93.184.216.34", family: 4 }];
          }
          // Rebind to loopback on subsequent poll
          return [{ address: "127.0.0.1", family: 4 }];
        },
      });
      // First call pins "public" class (using a short timeout so it doesn't wait on external IP,
      // or we can test private-lan -> loopback directly with our local server!)
      const lanRebindValidatorTransport = createNodePinnedSurgeTransport({
        resolveDns: async () => {
          dnsPhase++;
          if (dnsPhase === 1) {
            return [{ address: "10.255.255.1", family: 4 }];
          }
          return [{ address: "127.0.0.1", family: 4 }];
        },
      });
      const rebindClient = new SurgeClient({
        profile: {
          id: "rebind-test",
          label: "Rebind",
          scheme: "http",
          host: "rebind.example.local",
          port,
          allowInsecureRemoteHttp: true,
        },
        keyStore,
        transport: lanRebindValidatorTransport,
        timeoutMs: 100,
      });

      dnsPhase = 0;
      // First call establishes private-lan pin (connection to 10.255.255.1 times out/fails)
      await expect(rebindClient.getTrafficSpeed()).rejects.toBeInstanceOf(SurgeError);
      // Second call rebinds to 127.0.0.1 -> immediately blocked as FORBIDDEN_HOST
      await expect(rebindClient.getTrafficSpeed()).rejects.toMatchObject({
        code: "FORBIDDEN_HOST",
      });
      void rebindTransport;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
