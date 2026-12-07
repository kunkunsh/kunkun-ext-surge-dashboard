import { useMemo, useState } from "react";
import type { SurgeClient } from "@surge-dashboard/client";
import type { DnsResponse } from "@surge-dashboard/contract";
import type { SessionKeyStore } from "@surge-dashboard/core";
import { DetailDrawer } from "../components/DetailDrawer.js";
import { extractDnsRows, type NormalizedDnsRow } from "../format.js";
import { useSurgePolling } from "../hooks/useSurgePolling.js";

export interface DnsViewProps {
  readonly client: SurgeClient;
  readonly keyStore: SessionKeyStore;
  readonly searchQuery: string;
  readonly typeFilter: string;
  readonly resetKey: string;
}

export function DnsView({
  client,
  keyStore,
  searchQuery,
  typeFilter,
  resetKey,
}: DnsViewProps) {
  const [selected, setSelected] = useState<NormalizedDnsRow | null>(null);

  const { state, refresh } = useSurgePolling<DnsResponse>({
    enabled: true,
    resetKey: `${resetKey}:dns`,
    keyStore,
    fetcher: (signal) => client.getDns(signal),
  });

  const rows = useMemo(() => {
    if (!state.snapshot) return [];
    return extractDnsRows(state.snapshot);
  }, [state.snapshot]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const tf = typeFilter.trim().toLowerCase();
    return rows.filter((row) => {
      if (tf && tf !== "all" && row.type.toLowerCase() !== tf) return false;
      if (!q) return true;
      return (
        row.domain.toLowerCase().includes(q) ||
        row.data.toLowerCase().includes(q) ||
        row.dnsServer.toLowerCase().includes(q) ||
        row.comment.toLowerCase().includes(q)
      );
    });
  }, [rows, searchQuery, typeFilter]);

  return (
    <div className="sd-view-split">
      <div className="sd-view-main">
        <div className="sd-view-header">
          <div>
            <h2 className="sd-view-title">DNS Cache</h2>
            <p className="sd-muted">
              Read-only Surge DNS cache content (GET /v1/dns). Flush and delay
              tests are excluded in v1.
            </p>
          </div>
          <div className="sd-row-actions">
            <span className="sd-badge">{filtered.length} records</span>
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={refresh}
            >
              Refresh
            </button>
          </div>
        </div>

        {state.stale && state.lastError ? (
          <div className="sd-banner sd-banner-warn" role="status">
            Stale snapshot: {state.lastError.message}
          </div>
        ) : null}

        {!state.stale && state.lastError ? (
          <div className="sd-banner sd-banner-error" role="alert">
            {state.lastError.message}
          </div>
        ) : null}

        <div className="sd-table-wrap">
          <table className="sd-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Domain</th>
                <th>Data</th>
                <th>DNS Server</th>
                <th>Interface</th>
                <th>Comment</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="sd-empty-cell">
                    {state.status === "polling" && !state.snapshot
                      ? "Loading DNS cache…"
                      : "No DNS records"}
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
                    <td>
                      <span className="sd-chip">{row.type}</span>
                    </td>
                    <td className="sd-mono">{row.domain}</td>
                    <td className="sd-mono">{row.data}</td>
                    <td className="sd-mono">{row.dnsServer}</td>
                    <td>{row.iface}</td>
                    <td>{row.comment || "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <DetailDrawer
        title={selected?.domain ?? ""}
        subtitle={selected ? `DNS Type: ${selected.type}` : undefined}
        data={selected?.raw ?? null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
