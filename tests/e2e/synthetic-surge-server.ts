import http from "node:http";

export type SurgePlatformMode = "mac" | "ios";
export type SurgeTrapMode = "none" | "redirect" | "oversized" | "slow-drip";

export interface RecordedSurgeRequest {
  readonly method: string;
  readonly url: string;
  readonly pathname: string;
  readonly query: string;
  readonly hasXKeyHeader: boolean;
  readonly xKeyMatched: boolean;
}

export interface SyntheticSurgeServerOptions {
  readonly expectedKey: string;
  readonly mode?: SurgePlatformMode;
  readonly slowDripDelayMs?: number;
}

export interface SyntheticSurgeServer {
  readonly port: number;
  readonly origin: string;
  readonly requestLogs: RecordedSurgeRequest[];
  setPlatformMode(mode: SurgePlatformMode): void;
  setRouteTrap(pathname: string, trap: SurgeTrapMode): void;
  clearTraps(): void;
  assertZeroKeyLeakageInLogs(): void;
  close(): Promise<void>;
}

export async function startSyntheticSurgeServer(
  options: SyntheticSurgeServerOptions,
): Promise<SyntheticSurgeServer> {
  let platformMode: SurgePlatformMode = options.mode ?? "mac";
  const routeTraps = new Map<string, SurgeTrapMode>();
  const requestLogs: RecordedSurgeRequest[] = [];
  const slowDripDelayMs = options.slowDripDelayMs ?? 600;

  const server = http.createServer((req, res) => {
    const method = req.method ?? "GET";
    const rawUrl = req.url ?? "/";
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    const headerKey = req.headers["x-key"];
    const hasXKeyHeader = typeof headerKey === "string" && headerKey.length > 0;
    const xKeyMatched = headerKey === options.expectedKey;

    requestLogs.push({
      method,
      url: rawUrl,
      pathname: parsed.pathname,
      query: parsed.search,
      hasXKeyHeader,
      xKeyMatched,
    });

    // Dedicated trap routes (for direct HTTP trap checks) + per-route trap overrides
    const trap =
      parsed.pathname === "/v1/trap/redirect"
        ? "redirect"
        : parsed.pathname === "/v1/trap/oversized"
          ? "oversized"
          : parsed.pathname === "/v1/trap/slow-drip"
            ? "slow-drip"
            : (routeTraps.get(parsed.pathname) ?? "none");

    if (!xKeyMatched) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (trap === "redirect") {
      res.writeHead(302, {
        Location: "http://169.254.169.254/latest/meta-data/",
      });
      res.end();
      return;
    }

    if (trap === "oversized") {
      res.writeHead(200, { "Content-Type": "application/json" });
      const payloadChunk = "a".repeat(1_024 * 512);
      // Stream > 5 MB (5_000_000 bytes)
      for (let i = 0; i < 11; i += 1) {
        if (res.destroyed) break;
        res.write(payloadChunk);
      }
      res.end();
      return;
    }

    if (trap === "slow-drip") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"partial":');
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.end("true}");
        }
      }, slowDripDelayMs);
      req.on("close", () => clearTimeout(timer));
      return;
    }

    if (method !== "GET") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    switch (parsed.pathname) {
      case "/v1/traffic/speed":
        if (platformMode === "ios") {
          sendJson(404, { error: "Not supported on this Surge version" });
          return;
        }
        sendJson(200, {
          in: 24576,
          out: 8192,
          downloadSpeedHistory: [4096, 12288, 24576],
          uploadSpeedHistory: [1024, 4096, 8192],
        });
        return;

      case "/v1/policies": {
        const includeExternal =
          parsed.searchParams.get("include_external") === "true";
        sendJson(200, {
          proxies: ["ProxyA", "ProxyB"],
          "policy-groups": ["Auto", "Streaming"],
          ...(includeExternal
            ? {
                "external-policies": [
                  {
                    name: "ExtNode1",
                    group: "External",
                    identifier: "ext-1",
                  },
                ],
              }
            : {}),
        });
        return;
      }

      case "/v1/capture/sessions": {
        const includeSize = parsed.searchParams.get("include_size") === "true";
        sendJson(200, {
          sessions: [
            {
              name: "capture-2026-12-07",
              active: false,
              createdDate: 1700000000,
              requestCount: 12,
              ...(includeSize ? { size: 40960 } : {}),
            },
          ],
        });
        return;
      }

      case "/v1/requests/recent":
        sendJson(200, {
          requests: [
            {
              id: 1001,
              startDate: 1700000000,
              processPath: "curl",
              rule: "FINAL",
              policyName: "ProxyA",
              inBytes: 4096,
              outBytes: 1024,
              timing: 0.08,
              method: "GET",
              URL: "https://example.com/e2e-recent",
              status: "Completed",
            },
            {
              id: 1002,
              startDate: 1700000005,
              processPath: "Safari",
              rule: "DIRECT",
              policyName: "DIRECT",
              inBytes: 8192,
              outBytes: 2048,
              timing: 0.03,
              method: "GET",
              URL: "https://apple.com/e2e-safari",
              status: "Completed",
            },
          ],
        });
        return;

      case "/v1/requests/active":
        sendJson(200, {
          requests: [
            {
              id: 2001,
              startDate: 1700000010,
              processPath: "ssh",
              rule: "MATCH",
              policyName: "DIRECT",
              inBytes: 512,
              outBytes: 256,
              method: "TCP",
              URL: "ssh://e2e-host.example:22",
            },
          ],
        });
        return;

      case "/v1/traffic":
        sendJson(200, {
          startTime: 1700000000,
          interface: {
            en0: { in: 204800, out: 102400 },
          },
          connector: {
            ProxyA: { in: 150000, out: 75000, testBytes: 1024 },
          },
        });
        return;

      case "/v1/devices":
        if (platformMode === "ios") {
          sendJson(404, { error: "Surge Mac only" });
          return;
        }
        sendJson(200, {
          devices: [
            {
              identifier: "dev-mac-1",
              currentIP: "192.168.1.42",
              name: "E2E-MacBook-Pro",
              vendor: "Apple",
              upload: 2048,
              download: 8192,
              active: true,
            },
          ],
        });
        return;

      case "/v1/policy_groups":
        sendJson(200, {
          Auto: [{ name: "ProxyA" }, { name: "ProxyB" }],
          Streaming: [{ name: "ProxyB" }],
        });
        return;

      case "/v1/policy_groups/select": {
        const groupName = parsed.searchParams.get("group_name");
        if (!groupName) {
          sendJson(400, { error: "Missing group_name" });
          return;
        }
        sendJson(200, {
          policy: groupName === "Auto" ? "ProxyA" : "ProxyB",
        });
        return;
      }

      case "/v1/rules":
        sendJson(200, {
          rules: ["DOMAIN-SUFFIX,example.com,ProxyA", "FINAL,DIRECT"],
          available: true,
        });
        return;

      case "/v1/dns":
        sendJson(200, {
          local: [
            {
              domain: "localhost",
              data: "127.0.0.1",
              comment: "/etc/hosts",
            },
          ],
          dnsCache: [
            {
              domain: "e2e-dns.example",
              data: ["93.184.216.34"],
              server: "1.1.1.1",
            },
          ],
        });
        return;

      case "/v1/events":
        sendJson(200, {
          events: [
            {
              identifier: "ev-e2e-1",
              date: 1700000000,
              type: "Network",
              content: "E2E interface en0 connected",
            },
          ],
        });
        return;

      default:
        sendJson(404, { error: "Not Found" });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };

  return {
    port: addr.port,
    origin: `http://127.0.0.1:${addr.port}`,
    requestLogs,
    setPlatformMode(mode: SurgePlatformMode) {
      platformMode = mode;
    },
    setRouteTrap(pathname: string, trap: SurgeTrapMode) {
      if (trap === "none") {
        routeTraps.delete(pathname);
      } else {
        routeTraps.set(pathname, trap);
      }
    },
    clearTraps() {
      routeTraps.clear();
    },
    assertZeroKeyLeakageInLogs() {
      for (const entry of requestLogs) {
        if (
          entry.url.includes(options.expectedKey) ||
          /[?&]x-?key=/i.test(entry.url) ||
          /[?&]key=/i.test(entry.query)
        ) {
          throw new Error(
            `X-Key leaked in server request URL: ${entry.method} ${entry.url}`,
          );
        }
      }
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
