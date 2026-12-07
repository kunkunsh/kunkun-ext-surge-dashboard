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

  function getValidator(profileId: string, initialClass?: AddressClass) {
    let validator = validatorsByProfile.get(profileId);
    if (!validator) {
      validator = createDnsRebindingValidator(initialClass);
      validatorsByProfile.set(profileId, validator);
    }
    return validator;
  }

  return {
    async execute(request: SurgeRequest, externalSignal?: AbortSignal): Promise<SurgeResponse> {
      const { profile } = request;
      const validator = getValidator(
        profile.id,
        profile.addressClass === "hostname" ? undefined : profile.addressClass,
      );

      let pinnedAddress: { address: string; family: 4 | 6 };

      if (profile.hostKind === "ipv4") {
        validator.validate([profile.canonicalHost]);
        pinnedAddress = { address: profile.canonicalHost, family: 4 };
      } else if (profile.hostKind === "ipv6") {
        validator.validate([profile.canonicalHost]);
        pinnedAddress = { address: profile.canonicalHost, family: 6 };
      } else {
        const records = await resolveDns(profile.canonicalHost);
        const validation = validator.validate(records.map((r) => r.address));
        const firstPinnedIp = validation.pinnedIps[0]!;
        const matchingRecord = records.find((r) => r.address === firstPinnedIp) ?? records[0]!;
        pinnedAddress = {
          address: firstPinnedIp,
          family: matchingRecord.family,
        };
      }

      const url = new URL(request.url);
      const isHttps = profile.scheme === "https";
      const mod = isHttps ? https : http;

      return new Promise<SurgeResponse>((resolve, reject) => {
        let settled = false;
        const finishReject = (err: SurgeError) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };
        const finishResolve = (res: SurgeResponse) => {
          if (!settled) {
            settled = true;
            resolve(res);
          }
        };

        const lookup: http.AgentOptions["lookup"] = (_hostname, opts, cb) => {
          if (typeof opts === "object" && opts !== null && opts.all) {
            const addrs: LookupAddress[] = [
              { address: pinnedAddress.address, family: pinnedAddress.family },
            ];
            cb(null, addrs as unknown as string, pinnedAddress.family);
            return;
          }
          cb(null, pinnedAddress.address, pinnedAddress.family);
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

        req.setTimeout(request.timeoutMs, () => {
          req.destroy();
          finishReject(
            new SurgeError(
              "TIMEOUT",
              `Request timed out after ${request.timeoutMs}ms`,
            ),
          );
        });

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
