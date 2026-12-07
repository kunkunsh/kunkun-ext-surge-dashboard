import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  ProfileSchema,
  assertAllowedSurgeRequest,
  type SurgeReadOnlyRoute,
} from "@surge-dashboard/contract";
import {
  SurgeError,
  redactSecrets,
  validateApiKey,
  validateProfile,
} from "@surge-dashboard/core";
import {
  createNodePinnedSurgeTransport,
  type DnsResolver,
} from "@surge-dashboard/client/node";

const ALLOWED_BIND_HOSTS = new Set(["127.0.0.1", "::1"]);

const CORS_ALLOW_HEADERS = [
  "X-Key",
  "X-Companion-Token",
  "X-Surge-Target-Scheme",
  "X-Surge-Target-Host",
  "X-Surge-Target-Port",
  "X-Surge-Allow-Insecure-Http",
  "Accept",
].join(", ");

export interface CompanionProxyOptions {
  readonly host?: string;
  readonly port?: number;
  readonly allowedOrigin: string;
  readonly token?: string;
  readonly resolveDns?: DnsResolver;
  readonly log?: (line: string) => void;
}

export interface CompanionProxyInstance {
  readonly server: http.Server;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly allowedOrigin: string;
  close(): Promise<void>;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function readSingleHeader(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  if (Array.isArray(req.rawHeaders)) {
    let count = 0;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === lower) {
        count += 1;
        if (count > 1) {
          throw new SurgeError(
            "INVALID_PROFILE",
            `Duplicate "${name}" header is forbidden`,
          );
        }
      }
    }
  }
  const raw = req.headers[lower];
  if (Array.isArray(raw)) {
    throw new SurgeError(
      "INVALID_PROFILE",
      `Duplicate "${name}" header is forbidden`,
    );
  }
  if (typeof raw === "string") return raw;
  return undefined;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  corsOrigin?: string,
): void {
  const payload = JSON.stringify(body);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
  }
  res.writeHead(status, headers);
  res.end(payload);
}

function statusForSurgeError(err: SurgeError): number {
  switch (err.code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN_HOST":
    case "INVALID_PROFILE":
      return 403;
    case "REDIRECT_BLOCKED":
      return 502;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "TIMEOUT":
      return 504;
    case "UNSUPPORTED_ENDPOINT":
      return 404;
    case "NETWORK_ERROR":
    default:
      return 502;
  }
}

export async function startCompanionProxy(
  options: CompanionProxyOptions,
): Promise<CompanionProxyInstance> {
  const host = options.host ?? "127.0.0.1";
  if (!ALLOWED_BIND_HOSTS.has(host)) {
    throw new SurgeError(
      "FORBIDDEN_HOST",
      `Companion proxy must bind strictly to loopback (127.0.0.1 or ::1); got "${host}"`,
    );
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(options.allowedOrigin);
  } catch {
    throw new SurgeError(
      "INVALID_PROFILE",
      `Invalid allowedOrigin "${options.allowedOrigin}"`,
    );
  }
  const allowedOrigin = parsedOrigin.origin;
  const token = options.token ?? randomBytes(32).toString("hex");
  const log = options.log ?? ((line: string) => console.info(line));

  const upstreamTransport = createNodePinnedSurgeTransport({
    ...(options.resolveDns ? { resolveDns: options.resolveDns } : {}),
  });

  const server = http.createServer(async (req, res) => {
    let requestOrigin: string | undefined;
    try {
      requestOrigin = readSingleHeader(req, "origin");
    } catch (err) {
      sendJson(res, 400, {
        code: "INVALID_PROFILE",
        message: err instanceof Error ? err.message : "Invalid Origin header",
      });
      return;
    }

    // Mandatory strict single-origin check on EVERY request (including OPTIONS)
    if (!requestOrigin || requestOrigin !== allowedOrigin) {
      sendJson(res, 403, {
        code: "FORBIDDEN_HOST",
        message: "Missing or mismatched Origin header",
      });
      return;
    }

    try {
      if (req.method === "OPTIONS") {
        const reqMethod = readSingleHeader(req, "access-control-request-method");
        if (reqMethod && reqMethod.toUpperCase() !== "GET") {
          sendJson(res, 403, {
            code: "FORBIDDEN_HOST",
            message: "Only GET preflight is permitted",
          });
          return;
        }
        res.writeHead(204, {
          "Access-Control-Allow-Origin": allowedOrigin,
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        });
        res.end();
        return;
      }

      // Per-run random token verification
      const providedToken = readSingleHeader(req, "x-companion-token") ?? "";
      if (!providedToken || !constantTimeTokenMatch(providedToken, token)) {
        sendJson(
          res,
          401,
          {
            code: "UNAUTHORIZED",
            message: "Missing or invalid X-Companion-Token",
          },
          allowedOrigin,
        );
        return;
      }

      if (req.method !== "GET") {
        sendJson(
          res,
          405,
          {
            code: "FORBIDDEN_HOST",
            message: "Only GET method is allowed on v1 read-only Surge routes",
          },
          allowedOrigin,
        );
        return;
      }

      let reqUrl: URL;
      try {
        reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(
          res,
          400,
          {
            code: "INVALID_PROFILE",
            message: "Malformed request URL",
          },
          allowedOrigin,
        );
        return;
      }

      try {
        assertAllowedSurgeRequest("GET", reqUrl.pathname);
      } catch (err) {
        sendJson(
          res,
          403,
          {
            code: "FORBIDDEN_HOST",
            message:
              err instanceof Error
                ? err.message
                : "Route is not in the v1 read-only allowlist",
          },
          allowedOrigin,
        );
        return;
      }

      const targetScheme = readSingleHeader(req, "x-surge-target-scheme") ?? "";
      const targetHost = readSingleHeader(req, "x-surge-target-host") ?? "";
      const targetPortRaw = readSingleHeader(req, "x-surge-target-port") ?? "";
      const allowInsecureRaw =
        readSingleHeader(req, "x-surge-allow-insecure-http") ?? "false";
      const xKey = readSingleHeader(req, "x-key") ?? "";

      const activeSecrets = [token, ...(xKey ? [xKey] : [])];

      try {
        const profileCandidate = ProfileSchema.safeParse({
          id: "companion-target",
          label: "Companion Target",
          scheme: targetScheme,
          host: targetHost,
          port: Number(targetPortRaw),
          allowInsecureRemoteHttp: allowInsecureRaw === "true",
        });
        if (!profileCandidate.success) {
          throw new SurgeError(
            "INVALID_PROFILE",
            "Invalid target Surge profile headers",
          );
        }
        const validatedProfile = validateProfile(profileCandidate.data);
        const validKey = validateApiKey(xKey);

        const upstreamUrl = `${validatedProfile.origin}${reqUrl.pathname}${reqUrl.search}`;
        const abortController = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) {
            abortController.abort();
          }
        });

        const upstreamRes = await upstreamTransport.execute(
          {
            method: "GET",
            url: upstreamUrl,
            path: reqUrl.pathname as SurgeReadOnlyRoute,
            headers: {
              "X-Key": validKey,
              Accept: "application/json",
            },
            timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
            maxResponseBytes: MAX_RESPONSE_BYTES,
            profile: validatedProfile,
          },
          abortController.signal,
        );

        log(`[companion] GET ${reqUrl.pathname} -> ${upstreamRes.status}`);

        res.writeHead(upstreamRes.status, {
          "Content-Type":
            upstreamRes.headers["content-type"] ??
            "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": allowedOrigin,
          "Cache-Control": "no-store",
          Vary: "Origin",
        });
        res.end(upstreamRes.bodyText);
      } catch (err) {
        const sanitized = redactSecrets(
          err instanceof Error ? err : new Error(String(err)),
          activeSecrets,
        );
        const surgeErr =
          sanitized instanceof SurgeError
            ? sanitized
            : new SurgeError(
                err instanceof SurgeError ? err.code : "NETWORK_ERROR",
                sanitized.message,
              );

        const status = statusForSurgeError(surgeErr);
        log(
          `[companion] GET ${reqUrl.pathname} -> ERROR ${surgeErr.code} (${status})`,
        );
        sendJson(
          res,
          status,
          {
            code: surgeErr.code,
            message: surgeErr.message,
          },
          allowedOrigin,
        );
      }
    } catch (err) {
      const sanitized = redactSecrets(
        err instanceof Error ? err : new Error(String(err)),
        [token],
      );
      const status =
        err instanceof SurgeError && err.code === "INVALID_PROFILE" ? 400 : 500;
      sendJson(
        res,
        status,
        {
          code: err instanceof SurgeError ? err.code : "NETWORK_ERROR",
          message: sanitized.message,
        },
        allowedOrigin,
      );
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort =
    typeof addr === "object" && addr !== null ? addr.port : options.port ?? 0;

  return {
    server,
    host,
    port: actualPort,
    token,
    allowedOrigin,
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
