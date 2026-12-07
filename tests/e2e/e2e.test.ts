import http from "node:http";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { RPCChannel, type RPCMessage, type Transport } from "kkrpc/browser";
import { SurgeClient, type SurgeRequest } from "@surge-dashboard/client";
import { createNodePinnedSurgeTransport } from "@surge-dashboard/client/node";
import {
  ProfileSchema,
  SURGE_READ_ONLY_ROUTES,
  isAllowedSurgeMethod,
  isAllowedSurgeRoute,
  type SurgeErrorCode,
} from "@surge-dashboard/contract";
import {
  SessionKeyStore,
  SurgeError,
  redactString,
  validateProfile,
} from "@surge-dashboard/core";
import {
  SurgeDashboardApp,
  createMemoryProfileStorage,
} from "@surge-dashboard/web-ui";
import { startCompanionProxy } from "../../apps/web/src/server/companion-proxy.js";
import { createCompanionProxyTransport } from "../../apps/web/src/companion-transport.js";
import { App as KunkunApp } from "../../integrations/kunkun/src/App.js";
import {
  defaultConnectHost,
  type ProfileNetworkRequest,
  type ProfileNetworkResponse,
} from "../../integrations/kunkun/src/host-transport.js";
import type { FetchLike } from "../../packages/client/src/fetch-transport.js";
import { startSyntheticSurgeServer } from "./synthetic-surge-server.js";

/**
 * Node http.request-backed FetchLike for jsdom E2E tests where jsdom's
 * global AbortSignal instance is not an undici/Node AbortSignal.
 */
function createJsdomSafeFetch(allowedOrigin: string): FetchLike {
  return (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const headers: Record<string, string> = {
      Origin: allowedOrigin,
    };
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
      });
    }

    return new Promise<Response>((resolve, reject) => {
      if (init?.signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        reject(abortErr);
        return;
      }

      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          method: init?.method ?? "GET",
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const responseHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === "string") {
                responseHeaders.set(k, v);
              } else if (Array.isArray(v)) {
                responseHeaders.set(k, v.join(", "));
              }
            }
            resolve(
              new Response(Buffer.concat(chunks), {
                status: res.statusCode ?? 500,
                headers: responseHeaders,
              }),
            );
          });
          res.on("error", reject);
        },
      );

      const onAbort = () => {
        req.destroy();
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        reject(abortErr);
      };
      if (init?.signal) {
        init.signal.addEventListener("abort", onAbort, { once: true });
        req.on("close", () => init.signal?.removeEventListener("abort", onAbort));
      }

      req.on("error", reject);
      req.end();
    });
  };
}

function createInMemoryRpcPair(): {
  clientTransport: Transport<RPCMessage>;
  shellTransport: Transport<RPCMessage>;
} {
  const clientListeners = new Set<(msg: RPCMessage) => void>();
  const shellListeners = new Set<(msg: RPCMessage) => void>();

  const clientTransport: Transport<RPCMessage> = {
    send(msg) {
      queueMicrotask(() => {
        for (const listener of shellListeners) {
          listener(msg);
        }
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
        for (const listener of clientListeners) {
          listener(msg);
        }
      });
    },
    subscribe(listener) {
      shellListeners.add(listener);
      return () => shellListeners.delete(listener);
    },
  };

  return { clientTransport, shellTransport };
}

class HostRelayError extends Error {
  readonly code: string;
  readonly details: Readonly<{ surgeErrorCode: SurgeErrorCode; status?: number }>;

  constructor(
    code: string,
    message: string,
    details: Readonly<{ surgeErrorCode: SurgeErrorCode; status?: number }>,
  ) {
    super(message);
    this.name = "KunkunError";
    this.code = code;
    this.details = details;
  }
}

describe("Surge Dashboard E2E (Synthetic Surge HTTP API -> Web & Kunkun Frame)", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("Surface 1 (apps/web): exercises CompanionProxy, all 12 read-only routes, all 6 UI views, iOS 404 fallbacks, security traps, and zero X-Key leakage", async () => {
    const SECRET_X_KEY = "e2e-web-secret-key-98765";
    const allowedOrigin = "http://localhost:5173";
    const proxyLogs: string[] = [];

    const surge = await startSyntheticSurgeServer({
      expectedKey: SECRET_X_KEY,
      mode: "mac",
      slowDripDelayMs: 400,
    });
    cleanups.push(() => surge.close());

    const proxy = await startCompanionProxy({
      host: "127.0.0.1",
      allowedOrigin,
      log: (line) => proxyLogs.push(line),
    });
    cleanups.push(() => proxy.close());

    const proxyBase = `http://127.0.0.1:${proxy.port}`;

    // Verify 401 on direct Surge server with wrong/missing X-Key
    const directNoKey = await fetch(`${surge.origin}/v1/policies`);
    expect(directNoKey.status).toBe(401);
    const directWrongKey = await fetch(`${surge.origin}/v1/policies`, {
      headers: { "X-Key": "wrong-key" },
    });
    expect(directWrongKey.status).toBe(401);

    // Verify CompanionProxy 403 on wrong/missing Origin and 401 on missing X-Companion-Token
    const noOriginRes = await fetch(`${proxyBase}/v1/policies`);
    expect(noOriginRes.status).toBe(403);

    const wrongOriginRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(wrongOriginRes.status).toBe(403);

    const missingTokenRes = await fetch(`${proxyBase}/v1/policies`, {
      headers: { Origin: allowedOrigin },
    });
    expect(missingTokenRes.status).toBe(401);

    // Create CompanionProxy transport using jsdom-safe Node http fetch with Origin header
    const createProxiedTransport = (token = proxy.token) =>
      createCompanionProxyTransport({
        proxyOrigin: proxyBase,
        token,
        fetchImpl: createJsdomSafeFetch(allowedOrigin),
      });

    const profile = ProfileSchema.parse({
      id: "e2e-web-mac",
      label: "Synthetic Surge Mac",
      scheme: "http",
      host: "127.0.0.1",
      port: surge.port,
      allowInsecureRemoteHttp: false,
    });

    const keyStore = new SessionKeyStore();
    keyStore.setKey(profile.id, SECRET_X_KEY);

    const client = new SurgeClient({
      profile,
      keyStore,
      transport: createProxiedTransport(),
      timeoutMs: 150,
    });

    // Exercise all 12 verified read-only GET /v1/* routes via CompanionProxy -> real Surge server
    expect((await client.getTrafficSpeed()).in).toBe(24576);
    expect((await client.getPolicies({ include_external: true }))["external-policies"]?.length).toBe(1);
    expect((await client.getCaptureSessions({ include_size: true })).sessions[0]?.size).toBe(40960);
    expect((await client.getRecentRequests()).requests?.length).toBe(2);
    expect((await client.getActiveRequests()).requests?.length).toBe(1);
    expect((await client.getTraffic()).startTime).toBe(1700000000);
    expect((await client.getDevices()).devices?.[0]?.["name"]).toBe("E2E-MacBook-Pro");
    expect((await client.getPolicyGroups())["Auto"]).toBeTruthy();
    expect((await client.getPolicyGroupSelected("Auto")).policy).toBe("ProxyA");
    expect((await client.getRules()).available).toBe(true);
    expect((await client.getDns()).dnsCache?.length).toBe(1);
    expect((await client.getEvents()).events?.length).toBe(1);
    expect(SURGE_READ_ONLY_ROUTES).toHaveLength(12);

    // Security traps through CompanionProxy + SurgeClient
    surge.setRouteTrap("/v1/policies", "redirect");
    await expect(client.getPolicies()).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "REDIRECT_BLOCKED",
    );

    surge.setRouteTrap("/v1/policies", "oversized");
    await expect(client.getPolicies()).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "PAYLOAD_TOO_LARGE",
    );

    surge.setRouteTrap("/v1/policies", "slow-drip");
    await expect(client.getPolicies()).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "TIMEOUT",
    );
    surge.clearTraps();

    // Wrong X-Key -> UNAUTHORIZED
    const badKeyStore = new SessionKeyStore();
    badKeyStore.setKey(profile.id, "wrong-surge-key");
    const badKeyClient = new SurgeClient({
      profile,
      keyStore: badKeyStore,
      transport: createProxiedTransport(),
    });
    await expect(badKeyClient.getPolicies()).rejects.toSatisfy(
      (err: unknown) => err instanceof SurgeError && err.code === "UNAUTHORIZED",
    );

    // Render @surge-dashboard/web-ui SurgeDashboardApp wired to real CompanionProxy + Surge server
    const uiKeyStore = new SessionKeyStore();
    const uiStorage = createMemoryProfileStorage([profile]);
    const transport = createProxiedTransport();

    render(
      React.createElement(SurgeDashboardApp, {
        keyStore: uiKeyStore,
        profileStorage: uiStorage,
        createClient: (p, ks) =>
          new SurgeClient({ profile: p, keyStore: ks, transport }),
      }),
    );

    const keyInput = screen.getByLabelText("Surge HTTP API Key");
    fireEvent.change(keyInput, { target: { value: SECRET_X_KEY } });
    fireEvent.submit(keyInput.closest("form")!);

    // 1. Recent Requests
    await waitFor(() => {
      expect(screen.getByText("https://example.com/e2e-recent")).toBeTruthy();
    });

    // 2. Active Connection
    fireEvent.click(screen.getByRole("button", { name: "Active Connection" }));
    await waitFor(() => {
      expect(screen.getByText("ssh://e2e-host.example:22")).toBeTruthy();
    });

    // 3. DNS
    fireEvent.click(screen.getByRole("button", { name: "DNS" }));
    await waitFor(() => {
      expect(screen.getByText("e2e-dns.example")).toBeTruthy();
    });

    // 4. Devices (Mac mode -> 200)
    fireEvent.click(screen.getByRole("button", { name: "Devices" }));
    await waitFor(() => {
      expect(screen.getByText("E2E-MacBook-Pro")).toBeTruthy();
    });

    // Switch synthetic server to iOS mode and verify Devices 404 fallback
    surge.setPlatformMode("ios");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByText(/Surge Mac only \(4\.0\.6\+\)/i)).toBeTruthy();
    });

    // 5. Traffic Statistics (iOS mode -> traffic/speed 404 -> delta fallback)
    fireEvent.click(screen.getByRole("button", { name: "Traffic Statistics" }));
    await waitFor(() => {
      expect(screen.getByText(/Client-computed speed fallback/i)).toBeTruthy();
      expect(screen.getByText("ProxyA")).toBeTruthy();
    });

    // 6. Logbook (Event Center)
    fireEvent.click(
      screen.getByRole("button", { name: "Logbook (Event Center)" }),
    );
    await waitFor(() => {
      expect(screen.getByText("E2E interface en0 connected")).toBeTruthy();
      expect(
        screen.getByText(/has no REST HTTP API route in Surge/i),
      ).toBeTruthy();
    });

    // Assert zero X-Key leakage across storage, DOM, URLs, CompanionProxy logs, and Surge server logs
    expect(JSON.stringify(localStorage)).not.toContain(SECRET_X_KEY);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET_X_KEY);
    expect(document.cookie).not.toContain(SECRET_X_KEY);
    expect(window.location.href).not.toContain(SECRET_X_KEY);
    expect(document.body.innerHTML).not.toContain(SECRET_X_KEY);

    const joinedProxyLogs = proxyLogs.join("\n");
    expect(joinedProxyLogs).not.toContain(SECRET_X_KEY);
    expect(joinedProxyLogs).not.toContain(proxy.token);

    surge.assertZeroKeyLeakageInLogs();
  });

  it("Surface 2 (integrations/kunkun): exercises two-sided kkrpc RPCChannel -> NodePinnedSurgeTransport -> real Surge server, all 6 views, and pagehide clearance", async () => {
    const SECRET_X_KEY = "e2e-kunkun-secret-key-54321";

    const surge = await startSyntheticSurgeServer({
      expectedKey: SECRET_X_KEY,
      mode: "mac",
      slowDripDelayMs: 400,
    });
    cleanups.push(() => surge.close());

    // Pre-seed the default local profile in localStorage with the ephemeral Surge server port
    const localProfile = ProfileSchema.parse({
      id: "local-default",
      label: "Local Machine",
      scheme: "http",
      host: "127.0.0.1",
      port: surge.port,
      allowInsecureRemoteHttp: false,
    });
    localStorage.setItem(
      "surge-dashboard.profiles.v1",
      JSON.stringify([localProfile]),
    );

    const { clientTransport, shellTransport } = createInMemoryRpcPair();
    const nodePinnedTransport = createNodePinnedSurgeTransport();
    const grantedTuple = `local-default:http:127.0.0.1:${surge.port}:false`;
    const hostLifecycleCalls: string[] = [];
    const hostAuditLogs: string[] = [];

    const shellApi = {
      frame: {
        async hello(range: { min: number; max: number }) {
          hostLifecycleCalls.push(`frame.hello(${range.min}-${range.max})`);
          return { version: 4 };
        },
        async getSurface() {
          hostLifecycleCalls.push("frame.getSurface");
          return "main";
        },
        async getTheme() {
          hostLifecycleCalls.push("frame.getTheme");
          return "dark";
        },
        async ready() {
          hostLifecycleCalls.push("frame.ready");
        },
      },
      network: {
        async profileRequest(
          req: ProfileNetworkRequest,
        ): Promise<ProfileNetworkResponse> {
          hostLifecycleCalls.push(`network.profileRequest(${req.path})`);
          hostAuditLogs.push(
            `profile=${req.profile.id} method=${req.method} path=${req.path}`,
          );

          if (!isAllowedSurgeMethod(req.method) || !isAllowedSurgeRoute(req.path)) {
            throw new HostRelayError("FORBIDDEN_ROUTE", "Disallowed route", {
              surgeErrorCode: "FORBIDDEN_HOST",
            });
          }

          const tupleKey = `${req.profile.id}:${req.profile.scheme}:${req.profile.host}:${req.profile.port}:${String(req.profile.allowInsecureRemoteHttp)}`;
          if (tupleKey !== grantedTuple) {
            throw new HostRelayError("PERMISSION_DENIED", "Host grant denied", {
              surgeErrorCode: "FORBIDDEN_HOST",
            });
          }

          const validatedProfile = validateProfile({
            ...req.profile,
            label: req.profile.id,
          });
          const search = new URLSearchParams();
          if (req.query) {
            for (const [k, v] of Object.entries(req.query)) {
              search.set(k, String(v));
            }
          }
          const qs = search.toString();
          const url = `${validatedProfile.origin}${req.path}${qs ? `?${qs}` : ""}`;

          const surgeReq: SurgeRequest = {
            method: "GET",
            url,
            path: req.path,
            headers: {
              "X-Key": req.headers["X-Key"],
              Accept: "application/json",
            },
            timeoutMs: req.timeoutMs ?? 5000,
            maxResponseBytes: 5_000_000,
            profile: validatedProfile,
          };

          try {
            const res = await nodePinnedTransport.execute(surgeReq);
            return {
              status: res.status,
              statusText: String(res.status),
              headers: res.headers,
              body: res.bodyText,
            };
          } catch (err) {
            if (err instanceof SurgeError) {
              throw new HostRelayError(
                "HOST_ERROR",
                redactString(err.message, [req.headers["X-Key"]]),
                {
                  surgeErrorCode: err.code,
                  ...(err.status !== undefined ? { status: err.status } : {}),
                },
              );
            }
            throw err;
          }
        },
      },
    };

    new RPCChannel(shellTransport, { expose: shellApi });

    const keyStore = new SessionKeyStore();
    const { unmount } = render(
      React.createElement(KunkunApp, {
        keyStore,
        connectHost: () => defaultConnectHost({ transport: clientTransport }),
      }),
    );

    const keyInput = screen.getByLabelText("Surge HTTP API Key");
    fireEvent.change(keyInput, { target: { value: SECRET_X_KEY } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    // 1. Recent Requests
    await waitFor(() => {
      expect(screen.getByText("https://example.com/e2e-recent")).toBeTruthy();
    });

    // Verify kkrpc frame handshake happened before profileRequest
    expect(hostLifecycleCalls.slice(0, 5)).toEqual([
      "frame.hello(1-4)",
      "frame.getSurface",
      "frame.getTheme",
      "frame.ready",
      "network.profileRequest(/v1/requests/recent)",
    ]);

    // 2. Active Connection
    fireEvent.click(screen.getByRole("button", { name: "Active Connection" }));
    await waitFor(() => {
      expect(screen.getByText("ssh://e2e-host.example:22")).toBeTruthy();
    });

    // 3. DNS
    fireEvent.click(screen.getByRole("button", { name: "DNS" }));
    await waitFor(() => {
      expect(screen.getByText("e2e-dns.example")).toBeTruthy();
    });

    // 4. Devices
    fireEvent.click(screen.getByRole("button", { name: "Devices" }));
    await waitFor(() => {
      expect(screen.getByText("E2E-MacBook-Pro")).toBeTruthy();
    });

    // 5. Traffic Statistics
    fireEvent.click(screen.getByRole("button", { name: "Traffic Statistics" }));
    await waitFor(() => {
      expect(screen.getByText("en0")).toBeTruthy();
      expect(screen.getByText("ProxyA")).toBeTruthy();
    });

    // 6. Logbook (Event Center)
    fireEvent.click(
      screen.getByRole("button", { name: "Logbook (Event Center)" }),
    );
    await waitFor(() => {
      expect(screen.getByText("E2E interface en0 connected")).toBeTruthy();
    });

    // Verify SessionKeyStore holds the key in volatile memory only and clears on pagehide
    expect(keyStore.getActiveSecrets()).toEqual([SECRET_X_KEY]);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(keyStore.getActiveSecrets()).toEqual([]);

    // Verify zero X-Key leakage in storage, DOM, URLs, host logs, and Surge server logs
    expect(JSON.stringify(localStorage)).not.toContain(SECRET_X_KEY);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET_X_KEY);
    expect(document.cookie).not.toContain(SECRET_X_KEY);
    expect(window.location.href).not.toContain(SECRET_X_KEY);
    expect(document.body.innerHTML).not.toContain(SECRET_X_KEY);
    expect(hostAuditLogs.join("\n")).not.toContain(SECRET_X_KEY);
    surge.assertZeroKeyLeakageInLogs();

    unmount();
  });
});
