import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build as viteBuild } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { SurgeClient } from "@surge-dashboard/client";
import { SessionKeyStore, SurgeError } from "@surge-dashboard/core";
import { startCompanionProxy } from "../src/server/companion-proxy.js";
import {
  createCompanionProxyTransport,
  validateLoopbackProxyOrigin,
} from "../src/companion-transport.js";

describe("@surge-dashboard/web companion proxy & static bundle", () => {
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

  it("refuses to bind to non-loopback addresses (0.0.0.0 or ::)", async () => {
    await expect(
      startCompanionProxy({
        host: "0.0.0.0",
        allowedOrigin: "http://localhost:5173",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN_HOST" });

    await expect(
      startCompanionProxy({
        host: "::",
        allowedOrigin: "http://localhost:5173",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN_HOST" });
  });

  it("enforces strict single-origin, OPTIONS preflight, X-Companion-Token, GET-only, route allowlist, 3xx blocking, SSRF, and zero secret logging", async () => {
    const SECRET_X_KEY = "surge-secret-key-xyz";
    const logs: string[] = [];

    const mockSurge = await startMockSurgeServer((req, res) => {
      if (req.url === "/v1/policies") {
        expect(req.headers["x-key"]).toBe(SECRET_X_KEY);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            proxies: ["ProxyA"],
            "policy-groups": ["Auto"],
          }),
        );
        return;
      }
      if (req.url === "/v1/requests/recent") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest" });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });

    const allowedOrigin = "http://localhost:5173";
    const proxy = await startCompanionProxy({
      host: "127.0.0.1",
      allowedOrigin,
      log: (line) => logs.push(line),
    });
    cleanups.push(() => proxy.close());

    const proxyBase = `http://127.0.0.1:${proxy.port}`;

    // 1. Missing Origin -> 403
    const noOriginRes = await fetch(`${proxyBase}/v1/policies`);
    expect(noOriginRes.status).toBe(403);
    expect(noOriginRes.headers.get("access-control-allow-origin")).toBeNull();

    // 2. Mismatched Origin -> 403
    const badOriginRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(badOriginRes.status).toBe(403);

    // 3. Invalid OPTIONS preflight (wrong Origin & wrong method) -> 403
    const badPreflightOrigin = await fetch(`${proxyBase}/v1/policies`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(badPreflightOrigin.status).toBe(403);

    const badPreflightMethod = await fetch(`${proxyBase}/v1/policies`, {
      method: "OPTIONS",
      headers: {
        Origin: allowedOrigin,
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(badPreflightMethod.status).toBe(403);

    // 4. Valid OPTIONS preflight -> 204
    const goodPreflight = await fetch(`${proxyBase}/v1/policies`, {
      method: "OPTIONS",
      headers: {
        Origin: allowedOrigin,
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(goodPreflight.status).toBe(204);
    expect(goodPreflight.headers.get("access-control-allow-origin")).toBe(
      allowedOrigin,
    );

    // 5. Missing / wrong X-Companion-Token -> 401
    const noTokenRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: { Origin: allowedOrigin },
    });
    expect(noTokenRes.status).toBe(401);

    const wrongTokenRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: {
        Origin: allowedOrigin,
        "X-Companion-Token": "wrong-token",
      },
    });
    expect(wrongTokenRes.status).toBe(401);

    // 6. Non-GET method -> 405
    const postRes = await fetch(`${proxyBase}/v1/policy_groups/select`, {
      method: "POST",
      headers: {
        Origin: allowedOrigin,
        "X-Companion-Token": proxy.token,
      },
    });
    expect(postRes.status).toBe(405);

    // 7. Non-allowlisted route -> 403
    const badRouteRes = await fetch(`${proxyBase}/v1/dns/flush`, {
      headers: {
        Origin: allowedOrigin,
        "X-Companion-Token": proxy.token,
      },
    });
    expect(badRouteRes.status).toBe(403);

    // 8. SSRF target blocked -> 403
    const ssrfRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: {
        Origin: allowedOrigin,
        "X-Companion-Token": proxy.token,
        "X-Surge-Target-Scheme": "http",
        "X-Surge-Target-Host": "169.254.169.254",
        "X-Surge-Target-Port": "80",
        "X-Surge-Allow-Insecure-Http": "true",
        "X-Key": SECRET_X_KEY,
      },
    });
    expect(ssrfRes.status).toBe(403);

    // 9. Positive end-to-end via SurgeClient + createCompanionProxyTransport
    const keyStore = new SessionKeyStore();
    keyStore.setKey("surge-local", SECRET_X_KEY);

    const transport = createCompanionProxyTransport({
      proxyOrigin: proxyBase,
      token: proxy.token,
      fetchImpl: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("Origin", allowedOrigin);
        return fetch(input, { ...init, headers });
      },
    });

    const client = new SurgeClient({
      profile: {
        id: "surge-local",
        label: "Mock Surge",
        scheme: "http",
        host: "127.0.0.1",
        port: mockSurge.port,
      },
      keyStore,
      transport,
    });

    const policies = await client.getPolicies();
    expect(policies.proxies).toEqual(["ProxyA"]);

    // 10. Upstream 302 redirect -> REDIRECT_BLOCKED
    await expect(client.getRecentRequests()).rejects.toSatisfy((err: unknown) => {
      return err instanceof SurgeError && err.code === "REDIRECT_BLOCKED";
    });

    // 11. Zero X-Key or X-Companion-Token in logs
    const joinedLogs = logs.join("\n");
    expect(joinedLogs).not.toContain(SECRET_X_KEY);
    expect(joinedLogs).not.toContain(proxy.token);
  });

  it("handles malformed req.url, duplicate array headers, and premature res close cleanly (P2-2)", async () => {
    let upstreamAborted = false;
    const mockSurge = await startMockSurgeServer((req, res) => {
      if (req.url === "/v1/events") {
        req.on("close", () => {
          upstreamAborted = true;
        });
        // Hold response open until aborted
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ events: [] }));
    });

    const allowedOrigin = "http://localhost:5173";
    const proxy = await startCompanionProxy({
      host: "127.0.0.1",
      allowedOrigin,
      log: () => {},
    });
    cleanups.push(() => proxy.close());

    // 1. Malformed req.url via raw HTTP request (http://[::1 -> invalid URL)
    const malformedStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: proxy.port,
          method: "GET",
          path: "//[::1",
          headers: {
            Origin: allowedOrigin,
            "X-Companion-Token": proxy.token,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(malformedStatus).toBe(400);

    // 2. Duplicate array-valued security header (Origin or X-Companion-Token) -> 400
    const dupHeaderStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: proxy.port,
          method: "GET",
          path: "/v1/policies",
          headers: {
            Origin: allowedOrigin,
            "X-Companion-Token": [proxy.token, "extra-token"],
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(dupHeaderStatus).toBe(400);

    // 3. Premature client disconnect aborts upstream via res.on("close")
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: proxy.port,
          method: "GET",
          path: "/v1/events",
          headers: {
            Origin: allowedOrigin,
            "X-Companion-Token": proxy.token,
            "X-Surge-Target-Scheme": "http",
            "X-Surge-Target-Host": "127.0.0.1",
            "X-Surge-Target-Port": String(mockSurge.port),
            "X-Key": "test-key",
          },
        },
        () => {},
      );
      req.on("error", () => {});
      req.end();
      setTimeout(() => {
        req.destroy();
        setTimeout(resolve, 60);
      }, 40);
    });
    expect(upstreamAborted).toBe(true);
  });

  it("enforces strict http:// loopback validation on proxyOrigin (P2-3)", () => {
    expect(validateLoopbackProxyOrigin("http://127.0.0.1:6179")).toBe(
      "http://127.0.0.1:6179",
    );
    expect(validateLoopbackProxyOrigin("http://localhost:6179")).toBe(
      "http://localhost:6179",
    );
    expect(validateLoopbackProxyOrigin("http://[::1]:6179")).toBe(
      "http://[::1]:6179",
    );

    for (const bad of [
      "https://127.0.0.1:6179",
      "http://192.168.1.50:6179",
      "http://evil.example:6179",
      "http://user:pass@127.0.0.1:6179",
      "http://127.0.0.1:6179/extra",
      "http://127.0.0.1:6179?a=1",
      "http://[",
      "",
    ]) {
      expect(() =>
        createCompanionProxyTransport({
          proxyOrigin: bad,
          token: "tok",
        }),
      ).toThrowError(SurgeError);
    }
  });

  it("produces relative asset paths in index.html when built cleanly without pre-existing dist/ (P2-1)", async () => {
    const tempOutDir = mkdtempSync(
      path.join(os.tmpdir(), "surge-dashboard-web-build-"),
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
    } finally {
      rmSync(tempOutDir, { recursive: true, force: true });
    }
  });
});
