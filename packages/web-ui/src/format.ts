import type { TrafficResponse } from "@surge-dashboard/contract";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unitIdx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDurationMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTimestamp(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    }
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    }
    return value;
  }
  return "—";
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asString(v: unknown, fallback = "—"): string {
  if (typeof v === "string" && v.length > 0) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return fallback;
}

export interface NormalizedRequestRow {
  readonly id: string;
  readonly numericId: number;
  readonly dateRaw: number | string;
  readonly dateDisplay: string;
  readonly client: string;
  readonly host: string;
  readonly rule: string;
  readonly policy: string;
  readonly inBytes: number;
  readonly outBytes: number;
  readonly durationMs: number | undefined;
  readonly method: string;
  readonly url: string;
  readonly status: string;
  readonly raw: Record<string, unknown>;
}

export function extractRequestRow(
  record: Record<string, unknown>,
  index: number,
): NormalizedRequestRow {
  const idVal = record.id ?? index + 1;
  const url = asString(record.URL ?? record.url, "");
  let host = asString(record.remoteHost ?? record.host, "");
  if (!host && url) {
    try {
      host = new URL(url).hostname;
    } catch {
      host = url.split("/")[0] ?? "";
    }
  }
  const dateRaw =
    typeof record.startDate === "number" || typeof record.startDate === "string"
      ? record.startDate
      : typeof record.date === "number" || typeof record.date === "string"
        ? record.date
        : typeof record.time === "number" || typeof record.time === "string"
          ? record.time
          : "";
  const durationSec =
    typeof record.timing === "number"
      ? record.timing * 1000
      : typeof record.duration === "number"
        ? record.duration
        : typeof record.timeCost === "number"
          ? record.timeCost
          : undefined;

  return {
    id: String(idVal),
    numericId: typeof idVal === "number" ? idVal : index + 1,
    dateRaw,
    dateDisplay: formatTimestamp(dateRaw),
    client: asString(
      record.processPath ?? record.process ?? record.client ?? record.sourceIP,
      "System",
    ),
    host: host || "—",
    rule: asString(record.rule, "—"),
    policy: asString(record.policyName ?? record.policy, "—"),
    inBytes: asNumber(record.inBytes ?? record.in ?? record.download, 0),
    outBytes: asNumber(record.outBytes ?? record.out ?? record.upload, 0),
    durationMs: durationSec,
    method: asString(record.method, "TCP"),
    url: url || host || "—",
    status: asString(record.status, "—"),
    raw: record,
  };
}

export interface NormalizedDnsRow {
  readonly id: string;
  readonly type: string;
  readonly domain: string;
  readonly data: string;
  readonly dnsServer: string;
  readonly iface: string;
  readonly comment: string;
  readonly raw: Record<string, unknown>;
}

export function extractDnsRows(response: {
  dnsCache?: readonly Record<string, unknown>[] | undefined;
  local?: readonly Record<string, unknown>[] | undefined;
}): NormalizedDnsRow[] {
  const rows: NormalizedDnsRow[] = [];
  const pushItem = (
    item: Record<string, unknown>,
    defaultType: string,
    idx: number,
  ) => {
    const rawData = item.data ?? item.ips ?? item.value ?? item.addresses;
    const dataStr = Array.isArray(rawData)
      ? rawData.map(String).join(", ")
      : asString(rawData, "—");
    rows.push({
      id: `${defaultType}-${idx}-${asString(item.domain, "unknown")}`,
      type: asString(item.type ?? item.source, defaultType),
      domain: asString(item.domain ?? item.host, "—"),
      data: dataStr,
      dnsServer: asString(item.server ?? item.dnsServer, "—"),
      iface: asString(item.interface ?? item.iface, "Default"),
      comment: asString(item.comment, ""),
      raw: item,
    });
  };

  response.local?.forEach((item, idx) => pushItem(item, "Static", idx));
  response.dnsCache?.forEach((item, idx) => pushItem(item, "Dynamic", idx));
  return rows;
}

export interface NormalizedDeviceRow {
  readonly id: string;
  readonly ip: string;
  readonly name: string;
  readonly manufacturer: string;
  readonly upload: number;
  readonly download: number;
  readonly upload12h: number;
  readonly download12h: number;
  readonly active: boolean;
  readonly takeoverMode: string;
  readonly raw: Record<string, unknown>;
}

export function extractDeviceRows(
  devices: readonly Record<string, unknown>[] | undefined,
): NormalizedDeviceRow[] {
  if (!devices) return [];
  return devices.map((d, idx) => {
    const dhcp =
      typeof d.dhcpDevice === "object" && d.dhcpDevice !== null
        ? (d.dhcpDevice as Record<string, unknown>)
        : {};
    const ip = asString(d.currentIP ?? d.ip ?? dhcp.ip, "—");
    const name = asString(d.name ?? dhcp.name ?? d.hostName, "Unnamed Device");
    const active = Boolean(d.active ?? d.isActive ?? true);
    const hasBytes = d.upload !== undefined || d.download !== undefined;
    return {
      id: asString(d.identifier ?? d.mac ?? ip, `device-${idx}`),
      ip,
      name,
      manufacturer: asString(d.vendor ?? d.manufacturer ?? dhcp.vendor, "—"),
      upload: asNumber(d.upload ?? d.outBytes ?? (hasBytes ? 0 : undefined), 0),
      download: asNumber(d.download ?? d.inBytes ?? (hasBytes ? 0 : undefined), 0),
      upload12h: asNumber(d.upload12h ?? d.out12h, 0),
      download12h: asNumber(d.download12h ?? d.in12h, 0),
      active,
      takeoverMode: asString(d.takeoverMode ?? d.mode, "None"),
      raw: d,
    };
  });
}

export interface NormalizedEventRow {
  readonly id: string;
  readonly timeDisplay: string;
  readonly category: string;
  readonly title: string;
  readonly detail: string;
  readonly raw: Record<string, unknown>;
}

export function extractEventRows(
  events: readonly Record<string, unknown>[] | undefined,
): NormalizedEventRow[] {
  if (!events) return [];
  return events.map((ev, idx) => ({
    id: asString(ev.identifier ?? ev.id, `event-${idx}`),
    timeDisplay: formatTimestamp(ev.date ?? ev.time ?? ev.timestamp),
    category: asString(ev.type ?? ev.category, "General"),
    title: asString(ev.content ?? ev.title ?? ev.message, "Event"),
    detail: asString(ev.detail ?? ev.description, ""),
    raw: ev,
  }));
}

export interface TrafficBreakdownRow {
  readonly groupType: "Policy" | "Interface";
  readonly name: string;
  readonly inBytes: number;
  readonly outBytes: number;
  readonly testBytes: number;
}

export function extractTrafficSummary(traffic: TrafficResponse): {
  totalIn: number;
  totalOut: number;
  rows: TrafficBreakdownRow[];
} {
  let totalIn = 0;
  let totalOut = 0;
  const rows: TrafficBreakdownRow[] = [];

  const collect = (
    map: Record<string, unknown> | undefined,
    groupType: "Policy" | "Interface",
  ) => {
    if (!map) return;
    for (const [name, val] of Object.entries(map)) {
      if (typeof val !== "object" || val === null) continue;
      const stats = val as Record<string, unknown>;
      const inB = asNumber(stats.in ?? stats.inBytes ?? stats.download, 0);
      const outB = asNumber(stats.out ?? stats.outBytes ?? stats.upload, 0);
      const testB = asNumber(stats.testBytes, 0);
      rows.push({
        groupType,
        name,
        inBytes: inB,
        outBytes: outB,
        testBytes: testB,
      });
      if (groupType === "Interface") {
        totalIn += inB;
        totalOut += outB;
      }
    }
  };

  collect(traffic.interface, "Interface");
  collect(traffic.connector, "Policy");

  // Fallback if interface map is empty but connector map has totals
  if (totalIn === 0 && totalOut === 0 && rows.length > 0) {
    for (const row of rows) {
      totalIn += row.inBytes;
      totalOut += row.outBytes;
    }
  }

  return { totalIn, totalOut, rows };
}
