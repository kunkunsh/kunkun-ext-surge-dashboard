import { useCallback, useMemo } from "react";
import { SurgeClient } from "@surge-dashboard/client";
import { SessionKeyStore } from "@surge-dashboard/core";
import {
  DEFAULT_LOCAL_PROFILE,
  SurgeDashboardApp,
  createSafeProfileStorage,
  type SurgeClientFactory,
} from "@surge-dashboard/web-ui";
import {
  createKunkunFrameTransport,
  type ConnectHostFn,
} from "./host-transport.js";

export interface AppProps {
  readonly connectHost?: ConnectHostFn;
}

export function App({ connectHost }: AppProps = {}) {
  const keyStore = useMemo(() => new SessionKeyStore(), []);
  const profileStorage = useMemo(
    () => createSafeProfileStorage([DEFAULT_LOCAL_PROFILE]),
    [],
  );

  const transport = useMemo(
    () => createKunkunFrameTransport(connectHost ? { connectHost } : {}),
    [connectHost],
  );

  const createClient: SurgeClientFactory = useCallback(
    (profile, store) =>
      new SurgeClient({
        profile,
        keyStore: store,
        transport,
      }),
    [transport],
  );

  const transportSlot = (
    <div className="sd-banner" role="status">
      Kunkun Frame Transport (<code>network:profile-request</code>) — per-profile
      host+port authorization; <code>X-Key</code> stays in volatile session memory.
    </div>
  );

  return (
    <SurgeDashboardApp
      keyStore={keyStore}
      createClient={createClient}
      profileStorage={profileStorage}
      transportSlot={transportSlot}
    />
  );
}
