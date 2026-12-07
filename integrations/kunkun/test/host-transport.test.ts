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
import {
  createKunkunFrameTransport,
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
      kunkun: {
        permissions: string[];
        commands: { mode: string; main: string }[];
      };
    };

    expect(pkg.name).toBe("@surge-dashboard/kunkun");
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.type).toBe("module");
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
      expect(content).not.toMatch(/targetOrigin/);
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
        expect(bundle).not.toContain("companion-proxy");
        expect(bundle).not.toContain("node-transport");
        expect(bundle).not.toMatch(/addEventListener\(\s*["']message["']/);
        expect(bundle).not.toMatch(/postMessage\([^)]*,\s*["']\*["']/);
      }
    } finally {
      rmSync(tempOutDir, { recursive: true, force: true });
    }
  });
});
