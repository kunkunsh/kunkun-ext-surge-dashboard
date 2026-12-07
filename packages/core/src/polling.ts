import { SurgeError } from "./errors.js";
import { redactSecrets } from "./redact.js";

export const FOREGROUND_POLL_INTERVAL_MS = 1_500 as const;
export const BACKGROUND_POLL_INTERVAL_MS = 20_000 as const;

export type PollingVisibility = "foreground" | "background";
export type PollingStatus = "idle" | "polling" | "ready" | "error";

export interface PollingState<T> {
  readonly visibility: PollingVisibility;
  readonly intervalMs: number;
  readonly status: PollingStatus;
  readonly snapshot: T | null;
  readonly lastSuccessAt: number | null;
  readonly lastError: SurgeError | Error | null;
  readonly stale: boolean;
  readonly consecutiveErrors: number;
}

export type PollingEvent<T> =
  | { readonly type: "start" }
  | { readonly type: "success"; readonly snapshot: T; readonly timestamp: number }
  | {
      readonly type: "error";
      readonly error: SurgeError | Error;
      readonly secrets?: readonly string[];
    }
  | { readonly type: "setVisibility"; readonly visibility: PollingVisibility }
  | { readonly type: "reset" };

export function getPollingIntervalMs(visibility: PollingVisibility): number {
  return visibility === "foreground"
    ? FOREGROUND_POLL_INTERVAL_MS
    : BACKGROUND_POLL_INTERVAL_MS;
}

export function createInitialPollingState<T>(
  visibility: PollingVisibility = "foreground",
): PollingState<T> {
  return {
    visibility,
    intervalMs: getPollingIntervalMs(visibility),
    status: "idle",
    snapshot: null,
    lastSuccessAt: null,
    lastError: null,
    stale: false,
    consecutiveErrors: 0,
  };
}

export function reducePollingState<T>(
  state: PollingState<T>,
  event: PollingEvent<T>,
): PollingState<T> {
  switch (event.type) {
    case "start":
      return {
        ...state,
        status: "polling",
      };
    case "success":
      return {
        ...state,
        status: "ready",
        snapshot: event.snapshot,
        lastSuccessAt: event.timestamp,
        lastError: null,
        stale: false,
        consecutiveErrors: 0,
      };
    case "error": {
      const redactedError = redactSecrets(event.error, event.secrets ?? []);
      return {
        ...state,
        status: "error",
        // Retain last good snapshot on transient errors and mark stale
        snapshot: state.snapshot,
        lastError: redactedError,
        stale: state.snapshot !== null,
        consecutiveErrors: state.consecutiveErrors + 1,
      };
    }
    case "setVisibility":
      return {
        ...state,
        visibility: event.visibility,
        intervalMs: getPollingIntervalMs(event.visibility),
      };
    case "reset":
      return createInitialPollingState<T>(state.visibility);
  }
}
