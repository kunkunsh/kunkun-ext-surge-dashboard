import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SurgeClient, type SurgeTransport } from "@surge-dashboard/client";
import { SessionKeyStore } from "@surge-dashboard/core";
import {
  SurgeDashboardApp,
  createMemoryProfileStorage,
  type SurgeClientFactory,
} from "../src/index.js";
import { ProfileSchema } from "@surge-dashboard/contract";

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

function createMockClientFactory(
  overrides: Partial<
    Record<string, () => { status: number; bodyText: string }>
  > = {},
): SurgeClientFactory {
  return (profile, keyStore) => {
    const transport: SurgeTransport = {
      async execute(req) {
        if (overrides[req.path]) {
          const out = overrides[req.path]!();
          return { status: out.status, headers: {}, bodyText: out.bodyText };
        }
        switch (req.path) {
          case "/v1/requests/recent":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                requests: [
                  {
                    id: 101,
                    startDate: 1700000000,
                    processPath: "curl",
                    rule: "FINAL",
                    policyName: "ProxyA",
                    inBytes: 2048,
                    outBytes: 512,
                    timing: 0.12,
                    method: "GET",
                    URL: "https://example.com/api",
                    status: "Completed",
                  },
                  {
                    id: 102,
                    startDate: 1700000005,
                    processPath: "Safari",
                    rule: "DIRECT",
                    policyName: "DIRECT",
                    inBytes: 4096,
                    outBytes: 1024,
                    timing: 0.05,
                    method: "POST",
                    URL: "https://apple.com/news",
                    status: "Completed",
                  },
                ],
              }),
            };
          case "/v1/requests/active":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                requests: [
                  {
                    id: 201,
                    startDate: 1700000010,
                    processPath: "ssh",
                    rule: "MATCH",
                    policyName: "DIRECT",
                    inBytes: 100,
                    outBytes: 200,
                    method: "TCP",
                    URL: "ssh://github.com:22",
                  },
                ],
              }),
            };
          case "/v1/dns":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                local: [
                  {
                    domain: "localhost",
                    data: "127.0.0.1",
                    comment: "/etc/hosts",
                  },
                ],
                dnsCache: [
                  {
                    domain: "example.com",
                    data: ["93.184.216.34"],
                    server: "1.1.1.1",
                  },
                ],
              }),
            };
          case "/v1/devices":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                devices: [
                  {
                    identifier: "dev-1",
                    currentIP: "192.168.1.42",
                    name: "MacBook-Pro",
                    vendor: "Apple",
                    upload: 1024,
                    download: 4096,
                    active: true,
                  },
                ],
              }),
            };
          case "/v1/traffic":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                startTime: 1700000000,
                interface: {
                  en0: { in: 102400, out: 51200 },
                },
                connector: {
                  ProxyA: { in: 80000, out: 40000, testBytes: 512 },
                },
              }),
            };
          case "/v1/traffic/speed":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                in: 12500,
                out: 3400,
                downloadSpeedHistory: [1000, 5000, 12500],
                uploadSpeedHistory: [500, 1200, 3400],
              }),
            };
          case "/v1/events":
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({
                events: [
                  {
                    identifier: "ev-1",
                    date: 1700000000,
                    type: "Network",
                    content: "Interface en0 connected",
                  },
                ],
              }),
            };
          default:
            return { status: 404, headers: {}, bodyText: "{}" };
        }
      },
    };
    return new SurgeClient({ profile, keyStore, transport });
  };
}

describe("@surge-dashboard/web-ui", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("enforces host-free purity: zero fetch, @kunkunsh, node:*, or secret persistence in src/**", () => {
    const srcDir = path.resolve(import.meta.dirname, "../src");
    const files = collectSourceFiles(srcDir);
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/\bfetch\s*\(/);
      expect(content).not.toMatch(/from\s+["']@kunkunsh\//);
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toMatch(/\bsessionStorage\b/);
      expect(content).not.toMatch(/\bindexedDB\b/i);
      expect(content).not.toMatch(/document\.cookie/);
    }
  });

  it("renders all 6 views, supports sorting/filtering, and handles 404 on Devices & Traffic Speed", async () => {
    const keyStore = new SessionKeyStore();
    const storage = createMemoryProfileStorage([
      ProfileSchema.parse({
        id: "local",
        label: "Local Machine",
        scheme: "http",
        host: "127.0.0.1",
        port: 6171,
        allowInsecureRemoteHttp: false,
      }),
    ]);

    render(
      <SurgeDashboardApp
        keyStore={keyStore}
        createClient={createMockClientFactory({
          "/v1/devices": () => ({ status: 404, bodyText: "{}" }),
          "/v1/traffic/speed": () => ({ status: 404, bodyText: "{}" }),
        })}
        profileStorage={storage}
      />,
    );

    const keyInput = screen.getByLabelText("Surge HTTP API Key");
    fireEvent.change(keyInput, { target: { value: "test-key-123" } });
    fireEvent.submit(keyInput.closest("form")!);

    // View 1: Recent Requests
    await waitFor(() => {
      expect(screen.getByText("https://example.com/api")).toBeTruthy();
      expect(screen.getByText("https://apple.com/news")).toBeTruthy();
    });

    // Filter client-side
    const filterInput = screen.getByLabelText("Filter current view");
    fireEvent.change(filterInput, { target: { value: "apple" } });
    expect(screen.queryByText("https://example.com/api")).toBeNull();
    expect(screen.getByText("https://apple.com/news")).toBeTruthy();
    fireEvent.change(filterInput, { target: { value: "" } });

    // Open Detail Inspector drawer
    fireEvent.click(screen.getByText("https://example.com/api"));
    expect(screen.getByLabelText("Detail inspector")).toBeTruthy();

    // Ensure zero mutating buttons
    expect(screen.queryByText("Enable MitM")).toBeNull();
    expect(screen.queryByText("Purge DNS Cache")).toBeNull();

    // View 2: Active Connection
    fireEvent.click(screen.getByRole("button", { name: "Active Connection" }));
    await waitFor(() => {
      expect(screen.getByText("ssh://github.com:22")).toBeTruthy();
    });

    // View 3: DNS
    fireEvent.click(screen.getByRole("button", { name: "DNS" }));
    await waitFor(() => {
      expect(screen.getByText("example.com")).toBeTruthy();
      expect(screen.getByText("localhost")).toBeTruthy();
    });

    // View 4: Devices (404 -> Surge Mac only notice)
    fireEvent.click(screen.getByRole("button", { name: "Devices" }));
    await waitFor(() => {
      expect(screen.getByText(/Surge Mac only \(4\.0\.6\+\)/i)).toBeTruthy();
    });

    // View 5: Traffic Statistics (speed 404 -> client-computed delta fallback)
    fireEvent.click(screen.getByRole("button", { name: "Traffic Statistics" }));
    await waitFor(() => {
      expect(screen.getByText(/Client-computed speed fallback/i)).toBeTruthy();
      expect(screen.getByText("ProxyA")).toBeTruthy();
    });

    // View 6: Logbook (Event Center) + explicit Logbook REST absence notice
    fireEvent.click(
      screen.getByRole("button", { name: "Logbook (Event Center)" }),
    );
    await waitFor(() => {
      expect(screen.getByText("Interface en0 connected")).toBeTruthy();
      expect(
        screen.getByText(/has no REST HTTP API route in Surge/i),
      ).toBeTruthy();
    });
  });

  it("enforces zero X-Key leakage across storage, DOM, errors, auto-mask timer, disconnect, and pagehide", async () => {
    const SECRET = "SUPER_SECRET_SURGE_KEY_9911";
    const keyStore = new SessionKeyStore();
    const storage = createMemoryProfileStorage();

    const { unmount } = render(
      <SurgeDashboardApp
        keyStore={keyStore}
        createClient={createMockClientFactory({
          "/v1/requests/recent": () => {
            throw new Error(`Upstream failed with key ${SECRET}`);
          },
        })}
        profileStorage={storage}
      />,
    );

    const keyInput = screen.getByLabelText(
      "Surge HTTP API Key",
    ) as HTMLInputElement;
    expect(keyInput.getAttribute("autocomplete")).toBe("new-password");
    expect(keyInput.type).toBe("password");

    // Test reveal toggle & 12s auto-mask timer
    vi.useFakeTimers();
    const revealBtn = screen.getByLabelText("Reveal API key briefly");
    fireEvent.click(revealBtn);
    expect(keyInput.type).toBe("text");

    act(() => {
      vi.advanceTimersByTime(12_001);
    });
    expect(keyInput.type).toBe("password");
    vi.useRealTimers();

    // Enter secret and submit
    fireEvent.change(keyInput, { target: { value: SECRET } });
    fireEvent.submit(keyInput.closest("form")!);

    // Input value must be cleared immediately
    expect(keyInput.value).toBe("");
    expect(keyStore.hasKey("local-default")).toBe(true);
    expect(JSON.stringify(keyStore)).toBe('"[REDACTED]"');

    // Error banner must have secret redacted
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("[REDACTED]");
      expect(screen.getByRole("alert").textContent).not.toContain(SECRET);
    });

    // Zero leakage across storage, cookie, URL, DOM
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify(localStorage)).not.toContain(SECRET);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET);
    expect(document.cookie).not.toContain(SECRET);
    expect(window.location.href).not.toContain(SECRET);

    // Disconnect clears key
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(keyStore.hasKey("local-default")).toBe(false);

    // Reconnect and verify pagehide clears key
    const keyInput2 = screen.getByLabelText(
      "Surge HTTP API Key",
    ) as HTMLInputElement;
    fireEvent.change(keyInput2, { target: { value: SECRET } });
    fireEvent.submit(keyInput2.closest("form")!);
    expect(keyStore.hasKey("local-default")).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(keyStore.hasKey("local-default")).toBe(false);

    unmount();
  });

  it("blocks non-loopback http:// without explicit allowInsecureRemoteHttp confirmation", () => {
    const keyStore = new SessionKeyStore();
    const remoteProfile = ProfileSchema.parse({
      id: "remote-http",
      label: "Remote LAN",
      scheme: "http",
      host: "192.168.1.50",
      port: 6171,
      allowInsecureRemoteHttp: false,
    });
    const storage = createMemoryProfileStorage([remoteProfile]);

    render(
      <SurgeDashboardApp
        keyStore={keyStore}
        createClient={createMockClientFactory()}
        profileStorage={storage}
      />,
    );

    const keyInput = screen.getByLabelText("Surge HTTP API Key");
    fireEvent.change(keyInput, { target: { value: "my-key" } });
    fireEvent.submit(keyInput.closest("form")!);

    expect(keyStore.hasKey("remote-http")).toBe(false);
    expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);

    // Explicitly confirm insecure remote HTTP
    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    fireEvent.submit(keyInput.closest("form")!);

    expect(keyStore.hasKey("remote-http")).toBe(true);
  });
});
