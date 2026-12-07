import http from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build as viteBuild } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { SurgeClient } from "@surge-dashboard/client";
import {
  SURGE_READ_ONLY_ROUTES,
  type SurgeErrorCode,
} from "@surge-dashboard/contract";
import { SessionKeyStore, SurgeError } from "@surge-dashboard/core";
import { RPCChannel, type RPCMessage, type Transport } from "kkrpc/browser";
import {
  createKunkunFrameTransport,
  defaultConnectHost,
  extractSafeQuery,
  resolveParentOrigin,
  type ConnectHostFn,
  type ProfileNetworkRequest,
  type ProfileNetworkResponse,
} from "../src/host-transport.js";

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...collectFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

class MockKunkunError extends Error {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: string,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "KunkunError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

describe("@surge-dashboard/kunkun host-transport, manifest & bundle", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function startMockSurgeServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ port: number }> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        ),
    );
    const addr = server.address() as { port: number };
    return { port: addr.port };
  }

  it("declares strict frame manifest with network:profile-request permission only", () => {
    const pkgPath = path.resolve(import.meta.dirname, "../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name: string;
      private: boolean;
      license: string;
      type: string;
      dependencies: Record<string, string>;
      kunkun: {
        description?: string;
        shortDescription?: string;
        permissions: string[];
        commands: { mode: string; main: string }[];
      };
    };

    expect(pkg.name).toBe("@surge-dashboard/kunkun");
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.type).toBe("module");
    expect(pkg.dependencies["kkrpc"]).toBeDefined();
    expect(pkg.kunkun.description).toBe("Read-only Surge HTTP API dashboard");
    expect(pkg.kunkun.shortDescription).toBeUndefined();
    expect(pkg.kunkun.permissions).toEqual(["network:profile-request"]);
    expect(pkg.kunkun.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mode: "frame",
          main: "dist/index.html",
        }),
      ]),
    );
  });

  it("enforces source invariants (<300 lines glue, no postMessage, no fetch, no node:*, no storage)", () => {
    const srcDir = path.resolve(import.meta.dirname, "../src");
    const gluePath = path.join(srcDir, "host-transport.ts");
    const glueLines = readFileSync(gluePath, "utf8").split("\n").length;
    expect(glueLines).toBeLessThan(300);

    const files = collectFiles(srcDir).filter(
      (f) => f.endsWith(".ts") || f.endsWith(".tsx"),
    );
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/addEventListener\s*\(\s*["']message["']/);
      expect(content).not.toMatch(/targetOrigin\s*:\s*["']\*["']/);
      expect(content).not.toMatch(/\bfetch\s*\(/);
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toMatch(/companion-proxy/);
      expect(content).not.toMatch(/node-transport/);
      expect(content).not.toMatch(/host\.storage/);
      expect(content).not.toMatch(/\bsessionStorage\b/);
      expect(content).not.toMatch(/\bindexedDB\b/i);
    }
  });

  it("bridges SurgeClient through synthetic Host mediator to Surge HTTP API and strips set-cookie", async () => {
    const SECRET_X_KEY = "sentinel-kunkun-xkey-8f7e6d";
    const mockSurge = await startMockSurgeServer((req, res) => {
      if (req.url === "/v1/policies") {
        expect(req.headers["x-key"]).toBe(SECRET_X_KEY);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "session=evil",
        });
        res.end(
          JSON.stringify({
            proxies: ["ProxyA"],
            "policy-groups": ["Auto"],
          }),
        );
        return;
      }
      if (req.url === "/v1/devices") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });

    const grantedTuples = new Set<string>([
      `surge-local:http:127.0.0.1:${mockSurge.port}:false`,
    ]);

    const connectHost: ConnectHostFn = async () => ({
      host: {
        network: {
          async profileRequest(
            request: ProfileNetworkRequest,
          ): Promise<ProfileNetworkResponse> {
            expect(request.method).toBe("GET");
            expect(SURGE_READ_ONLY_ROUTES).toContain(request.path);
            expect(request.headers["X-Key"]).toBe(SECRET_X_KEY);

            const tupleKey = `${request.profile.id}:${request.profile.scheme}:${request.profile.host}:${request.profile.port}:${String(request.profile.allowInsecureRemoteHttp)}`;
            if (!grantedTuples.has(tupleKey)) {
              throw new MockKunkunError(
                "PERMISSION_DENIED",
                "Host grant denied",
                { surgeErrorCode: "FORBIDDEN_HOST" },
              );
            }

            const targetUrl = `http://${request.profile.host}:${request.profile.port}${request.path}`;
            const res = await fetch(targetUrl, {
              method: "GET",
              headers: { "X-Key": request.headers["X-Key"] },
              redirect: "manual",
            });

            const headers: Record<string, string> = {};
            res.headers.forEach((v, k) => {
              if (k.toLowerCase() !== "set-cookie") {
                headers[k.toLowerCase()] = v;
              }
            });

            return {
              status: res.status,
              statusText: res.statusText,
              headers,
              body: await res.text(),
            };
          },
        },
      },
    });

    const keyStore = new SessionKeyStore();
    keyStore.setKey("surge-local", SECRET_X_KEY);

    const transport = createKunkunFrameTransport({ connectHost });
    const client = new SurgeClient({
      profile: {
        id: "surge-local",
        label: "Local Machine",
        scheme: "http",
        host: "127.0.0.1",
        port: mockSurge.port,
        allowInsecureRemoteHttp: false,
      },
      keyStore,
      transport,
    });

    const policies = await client.getPolicies();
    expect(policies.proxies).toEqual(["ProxyA"]);

    // Optional Mac-only 404 endpoint maps to UNSUPPORTED_ENDPOINT
    await expect(client.getDevices()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SurgeError && err.code === "UNSUPPORTED_ENDPOINT",
    );

    // Ungranted profile port fails with FORBIDDEN_HOST
    const ungrantedClient = new SurgeClient({
      profile: {
        id: "surge-ungranted",
        label: "Other Machine",
        scheme: "http",
        host: "127.0.0.1",
        port: mockSurge.port + 1,
        allowInsecureRemoteHttp: false,
      },
      keyStore: (() => {
        const s = new SessionKeyStore();
        s.setKey("surge-ungranted", SECRET_X_KEY);
        return s;
      })(),
      transport,
    });

    await expect(ungrantedClient.getPolicies()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SurgeError && err.code === "FORBIDDEN_HOST",
    );
  });

  it("maps all KunkunError surgeErrorCodes and redacts X-Key from every error", async () => {
    const SECRET_X_KEY = "sentinel-kunkun-secret-key-999";
    const codes: SurgeErrorCode[] = [
      "FORBIDDEN_HOST",
      "REDIRECT_BLOCKED",
      "TIMEOUT",
      "PAYLOAD_TOO_LARGE",
      "UNAUTHORIZED",
      "UNSUPPORTED_ENDPOINT",
    ];

    for (const surgeErrorCode of codes) {
      const connectHost: ConnectHostFn = async () => ({
        host: {
          network: {
            async profileRequest() {
              throw new MockKunkunError(
                "HOST_ERROR",
                `Request failed with X-Key: ${SECRET_X_KEY} (${surgeErrorCode})`,
                { surgeErrorCode },
              );
            },
          },
        },
      });

      const keyStore = new SessionKeyStore();
      keyStore.setKey("p1", SECRET_X_KEY);
      const client = new SurgeClient({
        profile: {
          id: "p1",
          label: "Local Machine",
          scheme: "http",
          host: "127.0.0.1",
          port: 6171,
          allowInsecureRemoteHttp: false,
        },
        keyStore,
        transport: createKunkunFrameTransport({ connectHost }),
      });

      let caught: unknown;
      try {
        await client.getPolicies();
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SurgeError);
      const surgeErr = caught as SurgeError;
      expect(surgeErr.code).toBe(surgeErrorCode);
      expect(surgeErr.message).not.toContain(SECRET_X_KEY);
      expect(surgeErr.stack ?? "").not.toContain(SECRET_X_KEY);
    }
  });

  it("blocks 3xx redirects and oversized payloads at transport layer as defense-in-depth", async () => {
    const SECRET_X_KEY = "sentinel-defense-key";
    const keyStore = new SessionKeyStore();
    keyStore.setKey("p1", SECRET_X_KEY);

    const redirectTransport = createKunkunFrameTransport({
      connectHost: async () => ({
        host: {
          network: {
            async profileRequest() {
              return {
                status: 302,
                statusText: "Found",
                headers: { location: "http://169.254.169.254/" },
                body: "",
              };
            },
          },
        },
      }),
    });

    const redirectClient = new SurgeClient({
      profile: {
        id: "p1",
        label: "Local",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
      },
      keyStore,
      transport: redirectTransport,
    });

    await expect(redirectClient.getPolicies()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SurgeError && err.code === "REDIRECT_BLOCKED",
    );

    const oversizedTransport = createKunkunFrameTransport({
      connectHost: async () => ({
        host: {
          network: {
            async profileRequest() {
              return {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: "x".repeat(5_000_001),
              };
            },
          },
        },
      }),
    });

    const oversizedClient = new SurgeClient({
      profile: {
        id: "p1",
        label: "Local",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
      },
      keyStore,
      transport: oversizedTransport,
    });

    await expect(oversizedClient.getPolicies()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SurgeError && err.code === "PAYLOAD_TOO_LARGE",
    );
  });

  it("produces clean Vite build with relative ./assets/ paths and zero forbidden patterns", async () => {
    const tempOutDir = mkdtempSync(
      path.join(os.tmpdir(), "surge-dashboard-kunkun-build-"),
    );
    try {
      await viteBuild({
        root: path.resolve(import.meta.dirname, ".."),
        base: "./",
        logLevel: "silent",
        build: {
          outDir: tempOutDir,
          emptyOutDir: true,
        },
      });

      const html = readFileSync(path.join(tempOutDir, "index.html"), "utf8");
      expect(html).toContain("./assets/");
      expect(html).not.toContain('src="/assets/');
      expect(html).not.toContain('href="/assets/');

      const builtFiles = collectFiles(tempOutDir).filter((f) =>
        f.endsWith(".js"),
      );
      expect(builtFiles.length).toBeGreaterThan(0);

      for (const file of builtFiles) {
        const bundle = readFileSync(file, "utf8");
        expect(bundle).not.toContain("@kunkunsh/api");
        expect(bundle).not.toContain("companion-proxy");
        expect(bundle).not.toContain("node-transport");
        expect(bundle).not.toMatch(/window\.addEventListener\(\s*["']message["']/);
        expect(bundle).not.toMatch(/postMessage\([^)]*,\s*["']\*["']/);
      }
    } finally {
      rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  it("extractSafeQuery skips prototype-pollution keys, rejects x-key, and maps malformed URLs to INVALID_PROFILE (P3-1)", () => {
    const safe = extractSafeQuery(
      "http://127.0.0.1:6171/v1/policies?include_external=true&__proto__=polluted&constructor=bad&prototype=bad",
    );
    expect(safe).toEqual({ include_external: "true" });
    expect(Object.getPrototypeOf(safe)).toBeNull();

    expect(() =>
      extractSafeQuery("http://127.0.0.1:6171/v1/policies?x-key=secret"),
    ).toThrowError(SurgeError);

    let malformedErr: unknown;
    try {
      extractSafeQuery("not-a-valid-url");
    } catch (err) {
      malformedErr = err;
    }
    expect(malformedErr).toBeInstanceOf(SurgeError);
    expect((malformedErr as SurgeError).code).toBe("INVALID_PROFILE");
  });

  it("normalizes non-finite timeoutMs to DEFAULT_REQUEST_TIMEOUT_MS and clamps positive values (P3-2)", async () => {
    const recordedTimeouts: number[] = [];
    const transport = createKunkunFrameTransport({
      connectHost: async () => ({
        host: {
          network: {
            async profileRequest(req) {
              recordedTimeouts.push(req.timeoutMs ?? -1);
              return { status: 200, statusText: "OK", headers: {}, body: "{}" };
            },
          },
        },
      }),
    });

    const baseReq = {
      method: "GET" as const,
      url: "http://127.0.0.1:6171/v1/policies",
      path: "/v1/policies" as const,
      headers: { "X-Key": "test-key" },
      maxResponseBytes: 5_000_000,
      profile: {
        id: "p1",
        label: "Local",
        scheme: "http" as const,
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
        canonicalHost: "127.0.0.1",
        hostKind: "ipv4" as const,
        addressClass: "loopback" as const,
        origin: "http://127.0.0.1:6171",
      },
    };

    for (const timeoutMs of [Number.NaN, Number.POSITIVE_INFINITY, -100, 99_999, 1234.9]) {
      await transport.execute({ ...baseReq, timeoutMs });
    }
    expect(recordedTimeouts).toEqual([5000, 5000, 5000, 5000, 1234]);
  });

  it("cancels in-flight and pre-aborted requests via AbortSignal as TIMEOUT (P3-3)", async () => {
    const transport = createKunkunFrameTransport({
      connectHost: async () => ({
        host: {
          network: {
            profileRequest() {
              return new Promise<ProfileNetworkResponse>(() => {
                // Intentionally never resolves
              });
            },
          },
        },
      }),
    });

    const keyStore = new SessionKeyStore();
    keyStore.setKey("p1", "test-key");
    const client = new SurgeClient({
      profile: {
        id: "p1",
        label: "Local",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
      },
      keyStore,
      transport,
    });

    // Pre-aborted
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(client.getPolicies(undefined, preAborted.signal)).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "TIMEOUT",
    );

    // Aborted while in-flight
    const inFlight = new AbortController();
    const pending = client.getPolicies(undefined, inFlight.signal);
    inFlight.abort();
    await expect(pending).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "TIMEOUT",
    );
  });

  it("resolveParentOrigin fails closed when parent origin is missing in non-iframe environment", () => {
    expect(() => resolveParentOrigin()).toThrowError(SurgeError);
  });

  it("completes v2.1 kkrpc handshake ({ version: 4 }) and top-level network.profileRequest over two-sided RPCChannel (P1-R2-1, P2-R2-1)", async () => {
    const clientListeners = new Set<(msg: RPCMessage) => void>();
    const shellListeners = new Set<(msg: RPCMessage) => void>();

    const clientTransport: Transport<RPCMessage> = {
      send(msg) {
        queueMicrotask(() => {
          for (const listener of shellListeners) listener(msg);
        });
      },
      subscribe(listener) {
        clientListeners.add(listener);
        return () => clientListeners.delete(listener);
      },
    };
    const shellTransport: Transport<RPCMessage> = {
      send(msg) {
        queueMicrotask(() => {
          for (const listener of clientListeners) listener(msg);
        });
      },
      subscribe(listener) {
        shellListeners.add(listener);
        return () => shellListeners.delete(listener);
      },
    };

    const calls: string[] = [];
    const shellApi = {
      frame: {
        async hello(range: { min: number; max: number }) {
          calls.push(`frame.hello(${range.min}-${range.max})`);
          return { version: 4 };
        },
        async getSurface() {
          calls.push("frame.getSurface");
          return "main";
        },
        async getTheme() {
          calls.push("frame.getTheme");
          return "dark";
        },
        async ready() {
          calls.push("frame.ready");
        },
      },
      network: {
        async profileRequest(
          req: ProfileNetworkRequest,
        ): Promise<ProfileNetworkResponse> {
          calls.push(`network.profileRequest(${req.path})`);
          return {
            status: 200,
            statusText: "OK",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              proxies: ["ProxyA"],
              "policy-groups": ["Auto"],
            }),
          };
        },
      },
    };

    new RPCChannel(shellTransport, { expose: shellApi });

    const keyStore = new SessionKeyStore();
    keyStore.setKey("p1", "loopback-kkrpc-key");
    const client = new SurgeClient({
      profile: {
        id: "p1",
        label: "Local",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
      },
      keyStore,
      transport: createKunkunFrameTransport({
        connectHost: () => defaultConnectHost({ transport: clientTransport }),
      }),
    });

    const policies = await client.getPolicies();
    expect(policies.proxies).toEqual(["ProxyA"]);
    expect(calls).toEqual([
      "frame.hello(1-4)",
      "frame.getSurface",
      "frame.getTheme",
      "frame.ready",
      "network.profileRequest(/v1/policies)",
    ]);
  });
});
