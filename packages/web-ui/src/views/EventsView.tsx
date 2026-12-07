import { useMemo, useState } from "react";
import type { SurgeClient } from "@surge-dashboard/client";
import type { EventsResponse } from "@surge-dashboard/contract";
import type { SessionKeyStore } from "@surge-dashboard/core";
import { DetailDrawer } from "../components/DetailDrawer.js";
import { extractEventRows, type NormalizedEventRow } from "../format.js";
import { useSurgePolling } from "../hooks/useSurgePolling.js";

export interface EventsViewProps {
  readonly client: SurgeClient;
  readonly keyStore: SessionKeyStore;
  readonly searchQuery: string;
  readonly categoryFilter: string;
  readonly resetKey: string;
}

export function EventsView({
  client,
  keyStore,
  searchQuery,
  categoryFilter,
  resetKey,
}: EventsViewProps) {
  const [selected, setSelected] = useState<NormalizedEventRow | null>(null);

  const { state, refresh } = useSurgePolling<EventsResponse>({
    enabled: true,
    resetKey: `${resetKey}:events`,
    keyStore,
    fetcher: (signal) => client.getEvents(signal),
  });

  const rows = useMemo(() => {
    return extractEventRows(state.snapshot?.events);
  }, [state.snapshot]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const cf = categoryFilter.trim().toLowerCase();
    return rows.filter((row) => {
      if (cf && cf !== "all" && row.category.toLowerCase() !== cf) {
        return false;
      }
      if (!q) return true;
      return (
        row.title.toLowerCase().includes(q) ||
        row.detail.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q)
      );
    });
  }, [rows, searchQuery, categoryFilter]);

  return (
    <div className="sd-view-split">
      <div className="sd-view-main">
        <div className="sd-view-header">
          <div>
            <h2 className="sd-view-title">Logbook (Event Center)</h2>
            <p className="sd-muted">
              Read-only Surge Event Center feed (GET /v1/events).
            </p>
          </div>
          <div className="sd-row-actions">
            <span className="sd-badge">{filtered.length} events</span>
            <button
              type="button"
              className="sd-btn sd-btn-secondary"
              onClick={refresh}
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="sd-banner sd-banner-info" role="note">
          <strong>Note:</strong> Persistent Logbook (
          <code>surge-cli logbook</code>) has no REST HTTP API route in Surge;
          this view surfaces Event Center entries from{" "}
          <code>GET /v1/events</code>.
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
                <th>Time</th>
                <th>Category</th>
                <th>Title</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="sd-empty-cell">
                    {state.status === "polling" && !state.snapshot
                      ? "Loading Event Center…"
                      : "No events recorded"}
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
                    <td className="sd-mono">{row.timeDisplay}</td>
                    <td>
                      <span className="sd-chip">{row.category}</span>
                    </td>
                    <td>{row.title}</td>
                    <td>{row.detail || "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <DetailDrawer
        title={selected?.title ?? ""}
        subtitle={
          selected ? `${selected.category} · ${selected.timeDisplay}` : undefined
        }
        data={selected?.raw ?? null}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
