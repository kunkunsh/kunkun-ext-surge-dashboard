import { useCallback, useMemo, useRef, useState } from "react";
import { SurgeClient, createFetchSurgeTransport } from "@surge-dashboard/client";
import { SessionKeyStore } from "@surge-dashboard/core";
import {
  SurgeDashboardApp,
  type SurgeClientFactory,
} from "@surge-dashboard/web-ui";
import {
  createCompanionProxyTransport,
  validateLoopbackProxyOrigin,
} from "./companion-transport.js";

type TransportMode = "companion" | "direct";

export function App() {
  const keyStore = useMemo(() => new SessionKeyStore(), []);
  const [transportMode, setTransportMode] =
    useState<TransportMode>("companion");
  const [proxyOrigin, setProxyOrigin] = useState("http://127.0.0.1:6179");
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const [companionTokenVersion, setCompanionTokenVersion] = useState(0);
  const companionTokenRef = useRef<string>("");

  const proxyOriginError = useMemo(() => {
    if (transportMode !== "companion") return null;
    try {
      validateLoopbackProxyOrigin(proxyOrigin);
      return null;
    } catch (err) {
      return err instanceof Error
        ? err.message
        : "Invalid loopback Companion Proxy URL";
    }
  }, [transportMode, proxyOrigin]);

  const createClient: SurgeClientFactory = useCallback(
    (profile, store) => {
      const transport =
        transportMode === "companion"
          ? createCompanionProxyTransport({
              proxyOrigin,
              token: companionTokenRef.current,
            })
          : createFetchSurgeTransport();
      return new SurgeClient({
        profile,
        keyStore: store,
        transport,
      });
    },
    // companionTokenVersion ensures fresh transport when token is updated
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transportMode, proxyOrigin, companionTokenVersion],
  );

  const transportSlot = (
    <div className="sd-stack">
      <div className="sd-form-grid">
        <label className="sd-field">
          <span>Browser Transport Mode</span>
          <select
            value={transportMode}
            onChange={(e) =>
              setTransportMode(e.target.value as TransportMode)
            }
          >
            <option value="companion">
              Local Companion Proxy (Recommended)
            </option>
            <option value="direct">
              Direct Browser Fetch (Same-Origin / CORS)
            </option>
          </select>
        </label>

        {transportMode === "companion" ? (
          <>
            <label className="sd-field">
              <span>Companion Proxy URL (Loopback Only)</span>
              <input
                type="url"
                value={proxyOrigin}
                onChange={(e) => setProxyOrigin(e.target.value)}
                placeholder="http://127.0.0.1:6179"
                aria-invalid={proxyOriginError !== null}
              />
            </label>
            <label className="sd-field">
              <span>X-Companion-Token</span>
              <input
                ref={tokenInputRef}
                type="password"
                autoComplete="new-password"
                placeholder="Paste token from companion CLI"
                onChange={(e) => {
                  companionTokenRef.current = e.target.value;
                  setCompanionTokenVersion((v) => v + 1);
                }}
              />
            </label>
          </>
        ) : null}
      </div>
      {proxyOriginError ? (
        <div className="sd-banner sd-banner-error" role="alert">
          {proxyOriginError}
        </div>
      ) : null}
    </div>
  );

  return (
    <SurgeDashboardApp
      keyStore={keyStore}
      createClient={createClient}
      transportSlot={transportSlot}
    />
  );
}
