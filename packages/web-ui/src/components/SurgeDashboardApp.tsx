import { useCallback, useEffect, useMemo, useState } from "react";
import type { Profile } from "@surge-dashboard/contract";
import type { SurgeClient } from "@surge-dashboard/client";
import type { SessionKeyStore } from "@surge-dashboard/core";
import {
  DEFAULT_LOCAL_PROFILE,
  createSafeProfileStorage,
} from "../storage.js";
import type {
  DashboardViewId,
  ProfileStorage,
  SurgeClientFactory,
} from "../types.js";
import { DevicesView } from "../views/DevicesView.js";
import { DnsView } from "../views/DnsView.js";
import { EventsView } from "../views/EventsView.js";
import { RequestsView } from "../views/RequestsView.js";
import { TrafficView } from "../views/TrafficView.js";
import { ProfileConnectPanel } from "./ProfileConnectPanel.js";
import { SecondaryInfoModal } from "./SecondaryInfoModal.js";
import { Sidebar } from "./Sidebar.js";
import { Toolbar } from "./Toolbar.js";

export interface SurgeDashboardAppProps {
  readonly keyStore: SessionKeyStore;
  readonly createClient: SurgeClientFactory;
  readonly profileStorage?: ProfileStorage;
  readonly initialProfiles?: readonly Profile[];
  readonly initialView?: DashboardViewId;
  readonly clearKeyOnProfileSwitch?: boolean;
  readonly transportSlot?: React.ReactNode;
}

export function SurgeDashboardApp({
  keyStore,
  createClient,
  profileStorage,
  initialProfiles,
  initialView = "requests",
  clearKeyOnProfileSwitch = true,
  transportSlot,
}: SurgeDashboardAppProps) {
  const storage = useMemo(
    () =>
      profileStorage ??
      createSafeProfileStorage(initialProfiles ?? [DEFAULT_LOCAL_PROFILE]),
    [profileStorage, initialProfiles],
  );

  const [profiles, setProfiles] = useState<Profile[]>(() => {
    const loaded = storage.loadProfiles();
    return loaded.length > 0 ? loaded : [DEFAULT_LOCAL_PROFILE];
  });

  const [activeProfileId, setActiveProfileId] = useState<string>(
    () => profiles[0]?.id ?? DEFAULT_LOCAL_PROFILE.id,
  );
  const [connectedProfileId, setConnectedProfileId] = useState<string | null>(
    null,
  );
  const [showConnectPanel, setShowConnectPanel] = useState(true);
  const [activeView, setActiveView] = useState<DashboardViewId>(initialView);
  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarFilter, setSidebarFilter] = useState("all");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [sessionEpoch, setSessionEpoch] = useState(0);

  // Clear all volatile keys on pagehide and component unmount (DEC-03)
  useEffect(() => {
    const onPageHide = () => {
      keyStore.clearAll();
      setConnectedProfileId(null);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      keyStore.clearAll();
    };
  }, [keyStore]);

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;

  const connectedProfile =
    connectedProfileId !== null
      ? profiles.find((p) => p.id === connectedProfileId) ?? null
      : null;

  const client: SurgeClient | null = useMemo(() => {
    if (!connectedProfile || !keyStore.hasKey(connectedProfile.id)) {
      return null;
    }
    return createClient(connectedProfile, keyStore);
    // sessionEpoch forces client recreation when reconnecting with a new key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectedProfile, keyStore, createClient, sessionEpoch]);

  const handleSelectProfile = useCallback(
    (nextId: string) => {
      if (nextId === activeProfileId) return;
      if (clearKeyOnProfileSwitch && connectedProfileId) {
        keyStore.clearKey(connectedProfileId);
        setConnectedProfileId(null);
        setShowConnectPanel(true);
      }
      setActiveProfileId(nextId);
    },
    [activeProfileId, clearKeyOnProfileSwitch, connectedProfileId, keyStore],
  );

  const handleSaveProfile = useCallback(
    (saved: Profile) => {
      setProfiles((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        const next = exists
          ? prev.map((p) => (p.id === saved.id ? saved : p))
          : [...prev, saved];
        storage.saveProfiles(next);
        return next;
      });
      setActiveProfileId(saved.id);
    },
    [storage],
  );

  const handleDeleteProfile = useCallback(
    (profileId: string) => {
      keyStore.clearKey(profileId);
      if (connectedProfileId === profileId) {
        setConnectedProfileId(null);
        setShowConnectPanel(true);
      }
      setProfiles((prev) => {
        const next = prev.filter((p) => p.id !== profileId);
        const safeNext = next.length > 0 ? next : [DEFAULT_LOCAL_PROFILE];
        storage.saveProfiles(safeNext);
        if (activeProfileId === profileId) {
          setActiveProfileId(safeNext[0]!.id);
        }
        return safeNext;
      });
    },
    [activeProfileId, connectedProfileId, keyStore, storage],
  );

  const handleConnect = useCallback((profileId: string) => {
    setActiveProfileId(profileId);
    setConnectedProfileId(profileId);
    setShowConnectPanel(false);
    setSessionEpoch((n) => n + 1);
  }, []);

  const handleDisconnect = useCallback(() => {
    if (connectedProfileId) {
      keyStore.clearKey(connectedProfileId);
    }
    setConnectedProfileId(null);
    setShowConnectPanel(true);
    setSecondaryOpen(false);
  }, [connectedProfileId, keyStore]);

  const handleClearAllKeys = useCallback(() => {
    keyStore.clearAll();
    setConnectedProfileId(null);
    setShowConnectPanel(true);
    setSecondaryOpen(false);
  }, [keyStore]);

  const handleSelectView = useCallback((view: DashboardViewId) => {
    setActiveView(view);
    setSidebarFilter("all");
  }, []);

  const resetKey = `${connectedProfileId ?? "none"}:${sessionEpoch}`;

  return (
    <div className="sd-shell" data-theme={theme}>
      <Toolbar
        activeView={activeView}
        activeProfile={activeProfile}
        connected={client !== null}
        searchQuery={searchQuery}
        theme={theme}
        onSelectView={handleSelectView}
        onSearchChange={setSearchQuery}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        onToggleTheme={() =>
          setTheme((t) => (t === "dark" ? "light" : "dark"))
        }
        onOpenSecondaryModal={() => setSecondaryOpen(true)}
        onDisconnect={handleDisconnect}
      />

      <div className="sd-body">
        <Sidebar
          open={sidebarOpen}
          activeView={activeView}
          sidebarFilter={sidebarFilter}
          connected={client !== null}
          onSelectFilter={setSidebarFilter}
          onShowConnectionPanel={() => setShowConnectPanel((v) => !v)}
          onClose={() => setSidebarOpen(false)}
        />

        <main className="sd-main">
          {showConnectPanel || !client ? (
            <ProfileConnectPanel
              profiles={profiles}
              activeProfileId={activeProfileId}
              connected={client !== null}
              keyStore={keyStore}
              transportSlot={transportSlot}
              onSelectProfile={handleSelectProfile}
              onSaveProfile={handleSaveProfile}
              onDeleteProfile={handleDeleteProfile}
              onConnect={handleConnect}
              onDisconnect={handleDisconnect}
              onClearAllKeys={handleClearAllKeys}
            />
          ) : null}

          {client ? (
            <div className="sd-view-container">
              {activeView === "requests" ? (
                <RequestsView
                  mode="recent"
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  sidebarFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
              {activeView === "active" ? (
                <RequestsView
                  mode="active"
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  sidebarFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
              {activeView === "dns" ? (
                <DnsView
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  typeFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
              {activeView === "devices" ? (
                <DevicesView
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  activeFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
              {activeView === "traffic" ? (
                <TrafficView
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  groupFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
              {activeView === "events" ? (
                <EventsView
                  client={client}
                  keyStore={keyStore}
                  searchQuery={searchQuery}
                  categoryFilter={sidebarFilter}
                  resetKey={resetKey}
                />
              ) : null}
            </div>
          ) : null}
        </main>
      </div>

      <SecondaryInfoModal
        open={secondaryOpen}
        client={client}
        onClose={() => setSecondaryOpen(false)}
      />
    </div>
  );
}
