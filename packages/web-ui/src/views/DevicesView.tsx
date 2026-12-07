import { useMemo, useState } from "react";
import type { SurgeClient } from "@surge-dashboard/client";
import type { DevicesResponse } from "@surge-dashboard/contract";
import { SurgeError, type SessionKeyStore } from "@surge-dashboard/core";
import { DetailDrawer } from "../components/DetailDrawer.js";
import {
  extractDeviceRows,
  formatBytes,
  type NormalizedDeviceRow,
} from "../format.js";
import { useSurgePolling } from "../hooks/useSurgePolling.js";

export interface DevicesViewProps {
  readonly client: SurgeClient;
  readonly keyStore: SessionKeyStore;
  readonly searchQuery: string;
  readonly activeFilter: string;
  readonly resetKey: string;
}

export function DevicesView({
  client,
  keyStore,
  searchQuery,
  activeFilter,
  resetKey,
}: DevicesViewProps) {
  const [selected, setSelected] = useState<NormalizedDeviceRow | null>(null);

  const { state, refresh } = useSurgePolling<DevicesResponse>({
    enabled: true,
    resetKey: `${resetKey}:devices`,
    keyStore,
    fetcher: (signal) => client.getDevices(signal),
  });

  const isMacOnlyUnsupported =
    state.lastError instanceof SurgeError &&
    state.lastError.code === "UNSUPPORTED_ENDPOINT";

  const rows = useMemo(() => {
    return extractDeviceRows(state.snapshot?.devices);
  }, [state.snapshot]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const af = activeFilter.trim().toLowerCase();
    return rows.filter((row) => {
      if (af === "active" && !row.active) return false;
      if (af === "inactive" && row.active) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.ip.toLowerCase().includes(q) ||
        row.manufacturer.toLowerCase().includes(q)
      );
    });
  }, [rows, searchQuery, activeFilter]);

  return (
    <div className="sd-view-split">
      <div className="sd-view-main">
        <div className="sd-view-header">
          <div>
            <h2 className="sd-view-title">Devices</h2>
            <p className="sd-muted">
              Read-only connected &amp; saved devices (GET /v1/devices · Surge
              Mac 4.0.6+).
            </p>
          </div>
          <div className="sd-row-actions">
            <span className="sd-badge">{filtered.length} devices</span>
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={refresh}
            >
              Refresh
            </button>
          </div>
        </div>

        {isMacOnlyUnsupported ? (
          <div className="sd-banner sd-banner-info" role="status">
            <strong>Surge Mac only (4.0.6+):</strong> The{" "}
            <code>/v1/devices</code> endpoint returned <code>404</code> on this
            instance (for example, Surge iOS does not expose device management).
          </div>
        ) : null}

        {!isMacOnlyUnsupported && state.stale && state.lastError ? (
          <div className="sd-banner sd-banner-warn" role="status">
            Stale snapshot: {state.lastError.message}
          </div>
        ) : null}

        {!isMacOnlyUnsupported && !state.stale && state.lastError ? (
          <div className="sd-banner sd-banner-error" role="alert">
            {state.lastError.message}
          </div>
        ) : null}

        {!isMacOnlyUnsupported ? (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>IP Address</th>
                  <th>Device Name</th>
                  <th>Manufacturer</th>
                  <th>Takeover Mode</th>
                  <th>Upload</th>
                  <th>Download</th>
                  <th>12 hr Upload</th>
                  <th>12 hr Download</th>
                  <th>Active</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="sd-empty-cell">
                      {state.status === "polling" && !state.snapshot
                        ? "Loading devices…"
                        : "No devices found"}
                    </td>
                  </tr>
                ) : (
                  filtered.map((row) => (
                    <tr
                      key={row.id}
                      className={
                        selected?.id === row.id ? "is-selected" : undefined
                      }
                      onClick={() => setSelected(row)}
                    >
                      <td className="sd-mono">{row.ip}</td>
                      <td>{row.name}</td>
                      <td>{row.manufacturer}</td>
                      <td>{row.takeoverMode}</td>
                      <td className="sd-mono">{formatBytes(row.upload)}</td>
                      <td className="sd-mono">{formatBytes(row.download)}</td>
                      <td className="sd-mono">{formatBytes(row.upload12h)}</td>
                      <td className="sd-mono">
                        {formatBytes(row.download12h)}
                      </td>
                      <td>
                        <span
                          className={`sd-status-pill ${row.active ? "is-active" : ""}`}
                        >
                          {row.active ? "Active" : "Inactive"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <DetailDrawer
        title={selected?.name ?? ""}
        subtitle={selected?.ip}
        data={selected?.raw ?? null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
