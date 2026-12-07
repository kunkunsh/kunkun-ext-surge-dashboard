import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { SurgeClient } from "@surge-dashboard/client";
import type {
  RequestsActiveResponse,
  RequestsRecentResponse,
} from "@surge-dashboard/contract";
import type { SessionKeyStore } from "@surge-dashboard/core";
import { DetailDrawer } from "../components/DetailDrawer.js";
import {
  extractRequestRow,
  formatBytes,
  formatDurationMs,
  type NormalizedRequestRow,
} from "../format.js";
import { useSurgePolling } from "../hooks/useSurgePolling.js";

export type SortColumn =
  | "numericId"
  | "dateDisplay"
  | "client"
  | "rule"
  | "policy"
  | "outBytes"
  | "inBytes"
  | "durationMs"
  | "method"
  | "url";

export interface RequestsViewProps {
  readonly mode: "recent" | "active";
  readonly client: SurgeClient;
  readonly keyStore: SessionKeyStore;
  readonly searchQuery: string;
  readonly sidebarFilter: string;
  readonly resetKey: string;
  readonly onPollingMeta?: (meta: {
    stale: boolean;
    lastSuccessAt: number | null;
    errorMessage: string | null;
    refresh: () => void;
    intervalMs: number;
  }) => void;
}

export function RequestsView({
  mode,
  client,
  keyStore,
  searchQuery,
  sidebarFilter,
  resetKey,
}: RequestsViewProps) {
  const [sortCol, setSortCol] = useState<SortColumn>("numericId");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedRow, setSelectedRow] = useState<NormalizedRequestRow | null>(
    null,
  );

  const { state, refresh } = useSurgePolling<
    RequestsRecentResponse | RequestsActiveResponse
  >({
    enabled: true,
    resetKey: `${resetKey}:${mode}`,
    keyStore,
    fetcher: (signal) =>
      mode === "recent"
        ? client.getRecentRequests(signal)
        : client.getActiveRequests(signal),
  });

  const rows = useMemo(() => {
    const rawList = state.snapshot?.requests ?? [];
    return rawList.map((r, i) => extractRequestRow(r, i));
  }, [state.snapshot]);

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sf = sidebarFilter.trim().toLowerCase();

    const filtered = rows.filter((row) => {
      if (sf && sf !== "all") {
        const matchesClient = row.client.toLowerCase() === sf;
        const matchesHost = row.host.toLowerCase() === sf;
        if (!matchesClient && !matchesHost) return false;
      }
      if (!q) return true;
      return (
        row.url.toLowerCase().includes(q) ||
        row.host.toLowerCase().includes(q) ||
        row.client.toLowerCase().includes(q) ||
        row.rule.toLowerCase().includes(q) ||
        row.policy.toLowerCase().includes(q) ||
        row.method.toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      const av = a[sortCol] ?? 0;
      const bv = b[sortCol] ?? 0;
      let cmp = 0;
      if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv));
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, searchQuery, sidebarFilter, sortCol, sortDir]);

  const toggleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortDir("desc");
    }
  };

  const renderSortIcon = (col: SortColumn) => {
    if (sortCol !== col) return null;
    return sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />;
  };

  return (
    <div className="sd-view-split">
      <div className="sd-view-main">
        <div className="sd-view-header">
          <div>
            <h2 className="sd-view-title">
              {mode === "recent" ? "Recent Requests" : "Active Connection"}
            </h2>
            <p className="sd-muted">
              {mode === "recent"
                ? "Read-only recent HTTP/TCP requests (GET /v1/requests/recent)."
                : "Read-only live active connections (GET /v1/requests/active)."}
              {" · "}
              <span>
                Polling every {(state.intervalMs / 1000).toFixed(1)}s
              </span>
            </p>
          </div>
          <div className="sd-row-actions">
            <span className="sd-badge">{filteredAndSorted.length} items</span>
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
            Stale snapshot (retaining last good data):{" "}
            {state.lastError.message}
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
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("numericId")}
                  >
                    ID {renderSortIcon("numericId")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("dateDisplay")}
                  >
                    Date {renderSortIcon("dateDisplay")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("client")}
                  >
                    Client {renderSortIcon("client")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("rule")}
                  >
                    Rule {renderSortIcon("rule")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("policy")}
                  >
                    Policy {renderSortIcon("policy")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("outBytes")}
                  >
                    Up {renderSortIcon("outBytes")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("inBytes")}
                  >
                    Down {renderSortIcon("inBytes")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("durationMs")}
                  >
                    Duration {renderSortIcon("durationMs")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("method")}
                  >
                    Method {renderSortIcon("method")}
                  </button>
                </th>
                <th>
                  <button
                    type="button"
                    className="sd-sort-btn"
                    onClick={() => toggleSort("url")}
                  >
                    URL {renderSortIcon("url")}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredAndSorted.length === 0 ? (
                <tr>
                  <td colSpan={10} className="sd-empty-cell">
                    {state.status === "polling" && !state.snapshot
                      ? "Loading…"
                      : "No matching requests"}
                  </td>
                </tr>
              ) : (
                filteredAndSorted.map((row) => (
                  <tr
                    key={row.id}
                    className={
                      selectedRow?.id === row.id ? "is-selected" : undefined
                    }
                    onClick={() => setSelectedRow(row)}
                  >
                    <td className="sd-mono">{row.id}</td>
                    <td className="sd-mono">{row.dateDisplay}</td>
                    <td>{row.client}</td>
                    <td>{row.rule}</td>
                    <td>
                      <span className="sd-chip">{row.policy}</span>
                    </td>
                    <td className="sd-mono">{formatBytes(row.outBytes)}</td>
                    <td className="sd-mono">{formatBytes(row.inBytes)}</td>
                    <td className="sd-mono">
                      {formatDurationMs(row.durationMs)}
                    </td>
                    <td className="sd-mono">{row.method}</td>
                    <td className="sd-url-cell" title={row.url}>
                      {row.url}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <DetailDrawer
        title={selectedRow ? `${selectedRow.method} ${selectedRow.host}` : ""}
        subtitle={selectedRow ? `Request #${selectedRow.id}` : undefined}
        data={selectedRow?.raw ?? null}
        onClose={() => setSelectedRow(null)}
      />
    </div>
  );
}
