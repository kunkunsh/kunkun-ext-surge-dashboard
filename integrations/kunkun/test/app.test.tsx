// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SessionKeyStore } from "@surge-dashboard/core";
import { App } from "../src/App.js";
import type {
  ConnectHostFn,
  ProfileNetworkRequest,
  ProfileNetworkResponse,
} from "../src/host-transport.js";

function createSyntheticConnectHost(expectedKey: string): ConnectHostFn {
  return async () => ({
    host: {
      network: {
        async profileRequest(
          req: ProfileNetworkRequest,
        ): Promise<ProfileNetworkResponse> {
          if (req.headers["X-Key"] !== expectedKey) {
            return {
              status: 401,
              statusText: "Unauthorized",
              headers: {},
              body: "{}",
            };
          }
          switch (req.path) {
            case "/v1/requests/recent":
              return {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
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
                      URL: "https://example.com/kunkun-frame",
                      status: "Completed",
                    },
                  ],
                }),
              };
            case "/v1/requests/active":
              return {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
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
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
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
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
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
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  startTime: 1700000000,
                  interface: { en0: { in: 102400, out: 51200 } },
                  connector: {
                    ProxyA: { in: 80000, out: 40000, testBytes: 512 },
                  },
                }),
              };
            case "/v1/traffic/speed":
              return {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  in: 12500,
                  out: 3400,
                  downloadSpeedHistory: [1000, 5000, 12500],
                  uploadSpeedHistory: [500, 1200, 3400],
                }),
              };
            case "/v1/events":
              return {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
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
              return {
                status: 404,
                statusText: "Not Found",
                headers: {},
                body: "{}",
              };
          }
        },
      },
    },
  });
}

describe("@surge-dashboard/kunkun frame App", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders all 6 dashboard views via Kunkun frame transport without persisting X-Key", async () => {
    const SECRET_X_KEY = "sentinel-kunkun-frame-xkey-12345";
    render(<App connectHost={createSyntheticConnectHost(SECRET_X_KEY)} />);

    const keyInput = screen.getByLabelText("Surge HTTP API Key");
    fireEvent.change(keyInput, { target: { value: SECRET_X_KEY } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    // 1. Recent Requests
    await waitFor(() => {
      expect(
        screen.getByText("https://example.com/kunkun-frame"),
      ).toBeTruthy();
    });

    // 2. Active Connection
    fireEvent.click(screen.getByRole("button", { name: "Active Connection" }));
    await waitFor(() => {
      expect(screen.getByText("ssh://github.com:22")).toBeTruthy();
    });

    // 3. DNS
    fireEvent.click(screen.getByRole("button", { name: "DNS" }));
    await waitFor(() => {
      expect(screen.getByText("93.184.216.34")).toBeTruthy();
    });

    // 4. Devices
    fireEvent.click(screen.getByRole("button", { name: "Devices" }));
    await waitFor(() => {
      expect(screen.getByText("MacBook-Pro")).toBeTruthy();
    });

    // 5. Traffic Statistics
    fireEvent.click(screen.getByRole("button", { name: "Traffic Statistics" }));
    await waitFor(() => {
      expect(screen.getByText("en0")).toBeTruthy();
    });

    // 6. Logbook (Event Center)
    fireEvent.click(
      screen.getByRole("button", { name: "Logbook (Event Center)" }),
    );
    await waitFor(() => {
      expect(screen.getByText("Interface en0 connected")).toBeTruthy();
    });

    // Verify zero X-Key leakage in storage, URL, or rendered DOM
    expect(localStorage.getItem("surge-dashboard.profiles.v1") ?? "").not.toContain(
      SECRET_X_KEY,
    );
    expect(JSON.stringify(localStorage)).not.toContain(SECRET_X_KEY);
    expect(JSON.stringify(sessionStorage)).not.toContain(SECRET_X_KEY);
    expect(document.cookie).not.toContain(SECRET_X_KEY);
    expect(window.location.href).not.toContain(SECRET_X_KEY);
    expect(document.body.innerHTML).not.toContain(SECRET_X_KEY);
  });

  it("clears SessionKeyStore on pagehide and component unmount (P3-3)", async () => {
    const SECRET_X_KEY = "sentinel-kunkun-clear-on-hide";
    const keyStore = new SessionKeyStore();
    const { unmount } = render(
      <App
        keyStore={keyStore}
        connectHost={createSyntheticConnectHost(SECRET_X_KEY)}
      />,
    );

    fireEvent.change(screen.getByLabelText("Surge HTTP API Key"), {
      target: { value: SECRET_X_KEY },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => {
      expect(
        screen.getByText("https://example.com/kunkun-frame"),
      ).toBeTruthy();
    });
    expect(keyStore.getActiveSecrets()).toEqual([SECRET_X_KEY]);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(keyStore.getActiveSecrets()).toEqual([]);

    // Re-populate and verify unmount also clears all keys
    keyStore.setKey("local-default", SECRET_X_KEY);
    expect(keyStore.getActiveSecrets()).toEqual([SECRET_X_KEY]);
    unmount();
    expect(keyStore.getActiveSecrets()).toEqual([]);
  });
});
