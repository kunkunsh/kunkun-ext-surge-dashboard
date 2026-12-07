import { useMemo, useRef } from "react";
import type { SurgeClient } from "@surge-dashboard/client";
import type {
  TrafficResponse,
  TrafficSpeedResponse,
} from "@surge-dashboard/contract";
import { SurgeError, type SessionKeyStore } from "@surge-dashboard/core";
import {
  extractTrafficSummary,
  formatBytes,
  formatSpeed,
} from "../format.js";
import { useSurgePolling } from "../hooks/useSurgePolling.js";

export interface TrafficViewProps {
  readonly client: SurgeClient;
  readonly keyStore: SessionKeyStore;
  readonly searchQuery: string;
  readonly groupFilter: string;
  readonly resetKey: string;
}

interface FallbackSpeedState {
  readonly inRate: number;
  readonly outRate: number;
  readonly dlHistory: readonly number[];
  readonly ulHistory: readonly number[];
}

interface TrafficPollBundle {
  readonly traffic: TrafficResponse;
  readonly speed: TrafficSpeedResponse | null;
  readonly speedSupported: boolean;
  readonly fallbackSpeed: FallbackSpeedState | null;
}

function SpeedSparkline({
  downloadHistory,
  uploadHistory,
}: {
  readonly downloadHistory: readonly number[];
  readonly uploadHistory: readonly number[];
}) {
  const width = 420;
  const height = 96;
  const pad = 6;

  const allValues = [...downloadHistory, ...uploadHistory, 1];
  const maxVal = Math.max(...allValues, 1);

  const buildPath = (series: readonly number[]) => {
    if (series.length === 0) return "";
    if (series.length === 1) {
      const y = height - pad - ((series[0] ?? 0) / maxVal) * (height - pad * 2);
      return `M ${pad} ${y.toFixed(1)} L ${width - pad} ${y.toFixed(1)}`;
    }
    return series
      .map((val, idx) => {
        const x =
          pad + (idx / Math.max(1, series.length - 1)) * (width - pad * 2);
        const y = height - pad - (val / maxVal) * (height - pad * 2);
        return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  };

  return (
    <svg
      className="sd-sparkline"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Download and upload speed history"
    >
      <path
        d={buildPath(downloadHistory)}
        fill="none"
        stroke="var(--sd-accent)"
        strokeWidth="2"
      />
      <path
        d={buildPath(uploadHistory)}
        fill="none"
        stroke="var(--sd-accent-alt)"
        strokeWidth="2"
      />
    </svg>
  );
}

export function TrafficView({
  client,
  keyStore,
  searchQuery,
  groupFilter,
  resetKey,
}: TrafficViewProps) {
  const prevDeltaSampleRef = useRef<{
    timestamp: number;
    totalIn: number;
    totalOut: number;
    dlHistory: number[];
    ulHistory: number[];
    lastInRate: number;
    lastOutRate: number;
  }>({
    timestamp: 0,
    totalIn: 0,
    totalOut: 0,
    dlHistory: [],
    ulHistory: [],
    lastInRate: 0,
    lastOutRate: 0,
  });

  const { state, refresh } = useSurgePolling<TrafficPollBundle>({
    enabled: true,
    resetKey: `${resetKey}:traffic`,
    keyStore,
    fetcher: async (signal) => {
      const traffic = await client.getTraffic(signal);
      let speed: TrafficSpeedResponse | null = null;
      let speedSupported = true;
      let fallbackSpeed: FallbackSpeedState | null = null;
      try {
        speed = await client.getTrafficSpeed(signal);
      } catch (err) {
        if (err instanceof SurgeError && err.code === "UNSUPPORTED_ENDPOINT") {
          speedSupported = false;
          const summary = extractTrafficSummary(traffic);
          const now = Date.now();
          const prev = prevDeltaSampleRef.current;
          if (prev.timestamp > 0 && now > prev.timestamp) {
            const elapsedSec = (now - prev.timestamp) / 1000;
            const inRate = Math.max(
              0,
              (summary.totalIn - prev.totalIn) / elapsedSec,
            );
            const outRate = Math.max(
              0,
              (summary.totalOut - prev.totalOut) / elapsedSec,
            );
            prev.lastInRate = inRate;
            prev.lastOutRate = outRate;
            prev.dlHistory = [...prev.dlHistory.slice(-59), inRate];
            prev.ulHistory = [...prev.ulHistory.slice(-59), outRate];
          }
          prev.timestamp = now;
          prev.totalIn = summary.totalIn;
          prev.totalOut = summary.totalOut;
          fallbackSpeed = {
            inRate: prev.lastInRate,
            outRate: prev.lastOutRate,
            dlHistory: prev.dlHistory,
            ulHistory: prev.ulHistory,
          };
        } else {
          throw err;
        }
      }
      return { traffic, speed, speedSupported, fallbackSpeed };
    },
  });

  const summary = useMemo(() => {
    if (!state.snapshot) return { totalIn: 0, totalOut: 0, rows: [] };
    return extractTrafficSummary(state.snapshot.traffic);
  }, [state.snapshot]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const gf = groupFilter.trim().toLowerCase();
    return summary.rows.filter((r) => {
      if (gf && gf !== "all" && r.groupType.toLowerCase() !== gf) {
        return false;
      }
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.groupType.toLowerCase().includes(q)
      );
    });
  }, [summary.rows, searchQuery, groupFilter]);

  const speedSupported = state.snapshot?.speedSupported ?? true;
  const currentInSpeed = state.snapshot?.speed
    ? state.snapshot.speed.in
    : (state.snapshot?.fallbackSpeed?.inRate ?? 0);
  const currentOutSpeed = state.snapshot?.speed
    ? state.snapshot.speed.out
    : (state.snapshot?.fallbackSpeed?.outRate ?? 0);
  const dlHistory = state.snapshot?.speed
    ? state.snapshot.speed.downloadSpeedHistory
    : (state.snapshot?.fallbackSpeed?.dlHistory ?? []);
  const ulHistory = state.snapshot?.speed
    ? state.snapshot.speed.uploadSpeedHistory
    : (state.snapshot?.fallbackSpeed?.ulHistory ?? []);

  return (
    <div className="sd-view-main">
      <div className="sd-view-header">
        <div>
          <h2 className="sd-view-title">Traffic Statistics</h2>
          <p className="sd-muted">
            Aggregate counters (GET /v1/traffic) and 60s speed window (GET
            /v1/traffic/speed).
          </p>
        </div>
        <div className="sd-row-actions">
          <button
            type="button"
            className="sd-btn sd-btn-secondary"
            onClick={refresh}
          >
            Refresh
          </button>
        </div>
      </div>

      {!speedSupported ? (
        <div className="sd-banner sd-banner-info" role="status">
          <strong>Client-computed speed fallback:</strong>{" "}
          <code>/v1/traffic/speed</code> returned <code>404</code> (requires
          Surge iOS 6.1.0+ / Mac 6.13.0+). Live rates are computed from polling
          deltas.
        </div>
      ) : null}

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

      <div className="sd-metrics-grid">
        <div className="sd-metric-card">
          <span className="sd-metric-label">Download Speed</span>
          <strong className="sd-metric-value">
            {formatSpeed(currentInSpeed)}
          </strong>
        </div>
        <div className="sd-metric-card">
          <span className="sd-metric-label">Upload Speed</span>
          <strong className="sd-metric-value">
            {formatSpeed(currentOutSpeed)}
          </strong>
        </div>
        <div className="sd-metric-card">
          <span className="sd-metric-label">Total Download</span>
          <strong className="sd-metric-value">
            {formatBytes(summary.totalIn)}
          </strong>
        </div>
        <div className="sd-metric-card">
          <span className="sd-metric-label">Total Upload</span>
          <strong className="sd-metric-value">
            {formatBytes(summary.totalOut)}
          </strong>
        </div>
      </div>

      <div className="sd-chart-card">
        <div className="sd-chart-header">
          <span>60s Throughput History</span>
          <div className="sd-chart-legend">
            <span className="sd-legend-item">
              <span className="sd-dot sd-dot-dl" /> Download
            </span>
            <span className="sd-legend-item">
              <span className="sd-dot sd-dot-ul" /> Upload
            </span>
          </div>
        </div>
        <SpeedSparkline
          downloadHistory={dlHistory}
          uploadHistory={ulHistory}
        />
      </div>

      <div className="sd-table-wrap">
        <table className="sd-table">
          <thead>
            <tr>
              <th>Type</th>
              <th>Name</th>
              <th>Upload</th>
              <th>Download</th>
              <th>Test Bytes</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={5} className="sd-empty-cell">
                  {state.status === "polling" && !state.snapshot
                    ? "Loading traffic stats…"
                    : "No traffic breakdown entries"}
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => (
                <tr key={`${row.groupType}:${row.name}`}>
                  <td>
                    <span className="sd-chip">{row.groupType}</span>
                  </td>
                  <td>{row.name}</td>
                  <td className="sd-mono">{formatBytes(row.outBytes)}</td>
                  <td className="sd-mono">{formatBytes(row.inBytes)}</td>
                  <td className="sd-mono">
                    {row.testBytes > 0 ? formatBytes(row.testBytes) : "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
