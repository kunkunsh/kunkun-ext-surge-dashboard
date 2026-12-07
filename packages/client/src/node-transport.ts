import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupAddress } from "node:dns";
import {
  SurgeError,
  createDnsRebindingValidator,
  type AddressClass,
} from "@surge-dashboard/core";
import type { SurgeRequest, SurgeResponse, SurgeTransport } from "./transport.js";

export type DnsResolver = (hostname: string) => Promise<readonly { address: string; family: 4 | 6 }[]>;

const defaultDnsResolver: DnsResolver = async (hostname: string) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
};

export interface NodePinnedTransportOptions {
  readonly resolveDns?: DnsResolver;
}

/**
 * Node.js SurgeTransport enforcing:
 * - All A/AAAA record validation & cross-class DNS rebinding protection
 * - Socket lookup pinning to validated IP(s) with preserved Host / SNI
 * - redirect: "manual" (all 3xx rejected with REDIRECT_BLOCKED)
 * - 5 MB response body limit (PAYLOAD_TOO_LARGE)
 * - Standard TLS certificate validation (rejectUnauthorized: true)
 */
export function createNodePinnedSurgeTransport(
  options: NodePinnedTransportOptions = {},
): SurgeTransport {
  const resolveDns = options.resolveDns ?? defaultDnsResolver;
  const validatorsByProfile = new Map<
    string,
    ReturnType<typeof createDnsRebindingValidator>
  >();

  function getValidator(profileKey: string, initialClass?: AddressClass) {
    let validator = validatorsByProfile.get(profileKey);
    if (!validator) {
      validator = createDnsRebindingValidator(initialClass);
      validatorsByProfile.set(profileKey, validator);
    }
    return validator;
  }

  return {
    async execute(request: SurgeRequest, externalSignal?: AbortSignal): Promise<SurgeResponse> {
      const { profile } = request;
      const profileKey = `${profile.id}:${profile.scheme}:${profile.canonicalHost}:${profile.port}`;
      const validator = getValidator(
        profileKey,
        profile.addressClass === "hostname" ? undefined : profile.addressClass,
      );

      let pinnedAddresses: readonly { address: string; family: 4 | 6 }[];

      if (profile.hostKind === "ipv4") {
        validator.validate([profile.canonicalHost]);
        pinnedAddresses = [{ address: profile.canonicalHost, family: 4 }];
      } else if (profile.hostKind === "ipv6") {
        validator.validate([profile.canonicalHost]);
        pinnedAddresses = [{ address: profile.canonicalHost, family: 6 }];
      } else {
        const records = await resolveDns(profile.canonicalHost);
        const validation = validator.validate(records.map((r) => r.address));
        pinnedAddresses = validation.pinnedIps.map((ip) => {
          const matchingRecord = records.find((r) => r.address === ip);
          return {
            address: ip,
            family: matchingRecord?.family ?? (ip.includes(":") ? 6 : 4),
          };
        });
      }

      const url = new URL(request.url);
      const isHttps = profile.scheme === "https";
      const mod = isHttps ? https : http;

      return new Promise<SurgeResponse>((resolve, reject) => {
        let settled = false;
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
        const clearDeadline = () => {
          if (deadlineTimer !== undefined) {
            clearTimeout(deadlineTimer);
            deadlineTimer = undefined;
          }
        };
        const finishReject = (err: SurgeError) => {
          if (!settled) {
            settled = true;
            clearDeadline();
            reject(err);
          }
        };
        const finishResolve = (res: SurgeResponse) => {
          if (!settled) {
            settled = true;
            clearDeadline();
            resolve(res);
          }
        };

        const lookup: http.AgentOptions["lookup"] = (_hostname, opts, cb) => {
          const requestedFamily =
            typeof opts === "object" &&
            opts !== null &&
            (opts.family === 4 || opts.family === 6)
              ? opts.family
              : undefined;
          const filtered =
            requestedFamily !== undefined
              ? pinnedAddresses.filter((a) => a.family === requestedFamily)
              : pinnedAddresses;
          if (filtered.length === 0) {
            cb(
              new SurgeError(
                "FORBIDDEN_HOST",
                `No pinned address matches requested family ${requestedFamily}`,
              ),
              "",
              4,
            );
            return;
          }
          if (typeof opts === "object" && opts !== null && opts.all) {
            const addrs: LookupAddress[] = filtered.map((a) => ({
              address: a.address,
              family: a.family,
            }));
            cb(null, addrs as unknown as string, filtered[0]!.family);
            return;
          }
          const chosen = filtered[0]!;
          cb(null, chosen.address, chosen.family);
        };

        const req = mod.request(
          {
            protocol: url.protocol,
            hostname: profile.canonicalHost,
            port: profile.port,
            path: `${url.pathname}${url.search}`,
            method: request.method,
            headers: {
              ...request.headers,
              Host:
                profile.hostKind === "ipv6"
                  ? `[${profile.canonicalHost}]:${profile.port}`
                  : `${profile.canonicalHost}:${profile.port}`,
            },
            lookup,
            ...(isHttps
              ? {
                  rejectUnauthorized: true,
                  servername:
                    profile.hostKind === "hostname" ? profile.canonicalHost : undefined,
                }
              : {}),
          },
          (res) => {
            const status = res.statusCode ?? 0;

            if (status >= 300 && status < 400) {
              res.resume();
              finishReject(
                new SurgeError(
                  "REDIRECT_BLOCKED",
                  `HTTP redirect (${status}) is forbidden`,
                  { status },
                ),
              );
              return;
            }

            const contentLengthHeader = res.headers["content-length"];
            if (typeof contentLengthHeader === "string") {
              const declared = Number(contentLengthHeader);
              if (Number.isFinite(declared) && declared > request.maxResponseBytes) {
                res.destroy();
                finishReject(
                  new SurgeError(
                    "PAYLOAD_TOO_LARGE",
                    `Response Content-Length (${declared}) exceeds ${request.maxResponseBytes} bytes`,
                  ),
                );
                return;
              }
            }

            const chunks: Buffer[] = [];
            let totalBytes = 0;

            res.on("data", (chunk: Buffer) => {
              totalBytes += chunk.byteLength;
              if (totalBytes > request.maxResponseBytes) {
                res.destroy();
                finishReject(
                  new SurgeError(
                    "PAYLOAD_TOO_LARGE",
                    `Response body exceeded ${request.maxResponseBytes} bytes limit`,
                  ),
                );
                return;
              }
              chunks.push(chunk);
            });

            res.on("end", () => {
              const responseHeaders: Record<string, string> = {};
              for (const [k, v] of Object.entries(res.headers)) {
                if (typeof v === "string") {
                  responseHeaders[k.toLowerCase()] = v;
                } else if (Array.isArray(v)) {
                  responseHeaders[k.toLowerCase()] = v.join(", ");
                }
              }
              finishResolve({
                status,
                headers: responseHeaders,
                bodyText: Buffer.concat(chunks).toString("utf8"),
              });
            });

            res.on("error", (err) => {
              finishReject(
                new SurgeError("NETWORK_ERROR", err.message, { cause: err }),
              );
            });
          },
        );

        deadlineTimer = setTimeout(() => {
          req.destroy();
          finishReject(
            new SurgeError(
              "TIMEOUT",
              `Request timed out after ${request.timeoutMs}ms`,
            ),
          );
        }, request.timeoutMs);

        req.on("close", clearDeadline);

        const onAbort = () => {
          req.destroy();
          finishReject(new SurgeError("NETWORK_ERROR", "Request aborted"));
        };
        if (externalSignal) {
          if (externalSignal.aborted) {
            onAbort();
            return;
          }
          externalSignal.addEventListener("abort", onAbort, { once: true });
          req.on("close", () => {
            externalSignal.removeEventListener("abort", onAbort);
          });
        }

        req.on("error", (err) => {
          finishReject(
            new SurgeError("NETWORK_ERROR", err.message, { cause: err }),
          );
        });

        req.end();
      });
    },
  };
}
