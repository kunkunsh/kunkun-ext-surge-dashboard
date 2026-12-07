import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import { describe, expect, it } from "vitest";
import {
  BACKGROUND_POLL_INTERVAL_MS,
  FOREGROUND_POLL_INTERVAL_MS,
  SessionKeyStore,
  SurgeError,
  canonicalizeHost,
  createDnsRebindingValidator,
  createInitialPollingState,
  redactSecrets,
  reducePollingState,
  validateApiKey,
  validateProfile,
  validateResolvedAddresses,
} from "../src/index.js";

describe("@surge-dashboard/core", () => {
  it("enforces host-free purity invariant (zero node:* or DOM imports in src/**)", () => {
    const srcDir = path.resolve(import.meta.dirname, "../src");
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(path.join(srcDir, file), "utf8");
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toMatch(/\b(window|document|localStorage|sessionStorage|indexedDB)\b/);
      expect(content).not.toMatch(/@kunkunsh\//);
    }
  });

  it("canonicalizes IDNA/Punycode, trailing dots, and IPv6 literals", () => {
    const idna = canonicalizeHost("bücher.example.");
    expect(idna.canonicalHost).toBe("xn--bcher-kva.example");
    expect(idna.hostKind).toBe("hostname");

    const localhostDot = canonicalizeHost("LOCALHOST.");
    expect(localhostDot.canonicalHost).toBe("localhost");
    expect(localhostDot.addressClass).toBe("loopback");

    const ipv6 = canonicalizeHost("[0:0:0:0:0:0:0:1]");
    expect(ipv6.canonicalHost).toBe("::1");
    expect(ipv6.hostKind).toBe("ipv6");
    expect(ipv6.addressClass).toBe("loopback");

    // P3-1: "::" immediately preceding an IPv4 tail preserves "::"
    const publicV6WithV4Tail = canonicalizeHost("2001:db8::192.0.2.1");
    expect(publicV6WithV4Tail.hostKind).toBe("ipv6");
    expect(publicV6WithV4Tail.addressClass).toBe("public");
    expect(publicV6WithV4Tail.canonicalHost).toBe("2001:db8::c000:201");

    const ulaV6WithV4Tail = canonicalizeHost("fd00::127.0.0.1");
    expect(ulaV6WithV4Tail.hostKind).toBe("ipv6");
    expect(ulaV6WithV4Tail.addressClass).toBe("private-lan");
    expect(ulaV6WithV4Tail.canonicalHost).toBe("fd00::7f00:1");

    // Verify 64:ff9b::127.0.0.1 is parsed and specifically blocked as NAT64
    expect(() => canonicalizeHost("64:ff9b::127.0.0.1")).toThrow(/NAT64/);
  });

  it("rejects SSRF, metadata, unspecified, mapped/NAT64/link-local/multicast, and non-canonical IP literals", () => {
    const blockedHosts = [
      "169.254.169.254",
      "fd00:ec2::254",
      "0.0.0.0",
      "::",
      "::ffff:169.254.169.254",
      "::ffff:127.0.0.1",
      "64:ff9b::127.0.0.1",
      "64:ff9b::169.254.169.254",
      "fe80::1",
      "fe80::1%en0",
      "ff02::1",
      "224.0.0.1",
      "0177.0.0.1",
      "0x7f000001",
      "0x7f.0.0.1",
      "2130706433",
      "127.1",
      "127.0.1",
      "user@127.0.0.1",
      "127.0.0.1/path",
      "127.0.0.1 whitespace",
    ];

    for (const host of blockedHosts) {
      expect(() =>
        validateProfile({
          id: "neg",
          label: "Negative",
          scheme: "https",
          host,
          port: 6171,
        }),
      ).toThrowError(SurgeError);

      try {
        validateProfile({
          id: "neg",
          label: "Negative",
          scheme: "https",
          host,
          port: 6171,
        });
      } catch (err) {
        expect((err as SurgeError).code).toBe("INVALID_PROFILE");
      }
    }
  });

  it("enforces loopback-only http:// rule unless allowInsecureRemoteHttp is true", () => {
    // Loopback http:// allowed
    expect(
      validateProfile({
        id: "loopback",
        label: "Local",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
      }).origin,
    ).toBe("http://127.0.0.1:6171");

    // Remote http:// rejected by default
    expect(() =>
      validateProfile({
        id: "remote-http",
        label: "Remote",
        scheme: "http",
        host: "192.168.1.20",
        port: 6171,
      }),
    ).toThrowError(SurgeError);

    // Remote http:// allowed with explicit opt-in
    expect(
      validateProfile({
        id: "remote-http-optin",
        label: "Remote Opt-In",
        scheme: "http",
        host: "192.168.1.20",
        port: 6171,
        allowInsecureRemoteHttp: true,
      }).origin,
    ).toBe("http://192.168.1.20:6171");
  });

  it("blocks mixed A/AAAA records and cross-class DNS rebinding", () => {
    expect(() =>
      validateResolvedAddresses(["93.184.216.34", "169.254.169.254"]),
    ).toThrowError(SurgeError);

    expect(() =>
      validateResolvedAddresses(["93.184.216.34", "127.0.0.1"]),
    ).toThrowError(SurgeError);

    const publicValidator = createDnsRebindingValidator();
    expect(publicValidator.validate(["93.184.216.34"]).pinnedClass).toBe("public");
    expect(() => publicValidator.validate(["192.168.1.10"])).toThrowError(SurgeError);
    expect(() => publicValidator.validate(["127.0.0.1"])).toThrowError(SurgeError);

    const lanValidator = createDnsRebindingValidator();
    expect(lanValidator.validate(["192.168.1.10"]).pinnedClass).toBe("private-lan");
    expect(() => lanValidator.validate(["127.0.0.1"])).toThrowError(SurgeError);
  });

  it("validates X-Key against CR/LF/control chars and redacts SessionKeyStore", () => {
    expect(validateApiKey("valid-surge-key-123")).toBe("valid-surge-key-123");
    expect(() => validateApiKey("")).toThrowError(SurgeError);
    expect(() => validateApiKey("   ")).toThrowError(SurgeError);
    expect(() => validateApiKey("bad\r\nX-Injected: 1")).toThrowError(SurgeError);
    expect(() => validateApiKey("bad\nkey")).toThrowError(SurgeError);
    expect(() => validateApiKey("bad\u0000key")).toThrowError(SurgeError);
    expect(() => validateApiKey("bad\u007fkey")).toThrowError(SurgeError);

    const store = new SessionKeyStore();
    store.setKey("local", "super-secret-key");
    expect(store.getKey("local")).toBe("super-secret-key");
    expect(store.toJSON()).toBe("[REDACTED]");
    expect(JSON.stringify(store)).toBe('"[REDACTED]"');
    expect(store.toString()).toBe("[SessionKeyStore: REDACTED]");
    expect(util.inspect(store)).toBe("[SessionKeyStore: REDACTED]");

    store.clearKey("local");
    expect(store.hasKey("local")).toBe(false);
  });

  it("redacts active secrets and X-Key/Bearer patterns across Error.message, stack, and cause", () => {
    const secret = "my-top-secret-surge-key";
    const rootCause = new Error(
      `Upstream failed with X-Key: ${secret} and ?x-key=${secret}`,
    );
    rootCause.stack = `Error: Upstream failed with ${secret}\n    at fetchData (client.ts:10:5)`;

    const outer = new SurgeError(
      "NETWORK_ERROR",
      `Request failed for Bearer ${secret}`,
      { cause: rootCause },
    );
    outer.stack = `SurgeError: Request failed with ${secret}\n    at request (client.ts:20:5)`;

    const sanitized = redactSecrets(outer, [secret]);
    expect(sanitized.message).not.toContain(secret);
    expect(sanitized.stack).not.toContain(secret);
    expect((sanitized.cause as Error).message).not.toContain(secret);
    expect((sanitized.cause as Error).stack).not.toContain(secret);
    expect(sanitized.message).toContain("[REDACTED]");
  });

  it("manages polling intervals and retains last-good snapshot with stale flag on error", () => {
    let state = createInitialPollingState<{ count: number }>("foreground");
    expect(state.intervalMs).toBe(FOREGROUND_POLL_INTERVAL_MS);

    state = reducePollingState(state, { type: "start" });
    state = reducePollingState(state, {
      type: "success",
      snapshot: { count: 5 },
      timestamp: 1000,
    });
    expect(state.status).toBe("ready");
    expect(state.stale).toBe(false);
    expect(state.snapshot).toEqual({ count: 5 });

    state = reducePollingState(state, {
      type: "error",
      error: new Error("timeout with X-Key: secret123"),
      secrets: ["secret123"],
    });
    expect(state.status).toBe("error");
    expect(state.stale).toBe(true);
    expect(state.snapshot).toEqual({ count: 5 });
    expect(state.consecutiveErrors).toBe(1);
    expect(state.lastError?.message).not.toContain("secret123");

    state = reducePollingState(state, {
      type: "setVisibility",
      visibility: "background",
    });
    expect(state.intervalMs).toBe(BACKGROUND_POLL_INTERVAL_MS);
  });
});
