import type { Profile, ProfileInput } from "@surge-dashboard/contract";
import type { SurgeClient } from "@surge-dashboard/client";
import type { SessionKeyStore } from "@surge-dashboard/core";

export type DashboardViewId =
  | "requests"
  | "active"
  | "dns"
  | "devices"
  | "traffic"
  | "events";

export const DASHBOARD_VIEWS: readonly {
  readonly id: DashboardViewId;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "requests", label: "Recent Requests", shortLabel: "Requests" },
  { id: "active", label: "Active Connection", shortLabel: "Active" },
  { id: "dns", label: "DNS", shortLabel: "DNS" },
  { id: "devices", label: "Devices", shortLabel: "Devices" },
  { id: "traffic", label: "Traffic Statistics", shortLabel: "Traffic" },
  { id: "events", label: "Logbook (Event Center)", shortLabel: "Events" },
] as const;

export type SurgeClientFactory = (
  profile: ProfileInput,
  keyStore: SessionKeyStore,
) => SurgeClient;

export interface ProfileStorage {
  loadProfiles(): Profile[];
  saveProfiles(profiles: readonly Profile[]): void;
}
