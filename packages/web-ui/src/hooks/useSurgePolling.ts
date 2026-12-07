import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  SessionKeyStore,
  SurgeError,
  createInitialPollingState,
  reducePollingState,
  type PollingEvent,
  type PollingState,
  type PollingVisibility,
} from "@surge-dashboard/core";

export interface UseSurgePollingOptions<T> {
  readonly enabled: boolean;
  readonly resetKey: string;
  readonly keyStore: SessionKeyStore;
  readonly fetcher: (signal: AbortSignal) => Promise<T>;
}

export interface UseSurgePollingResult<T> {
  readonly state: PollingState<T>;
  readonly refresh: () => void;
}

function getCurrentVisibility(): PollingVisibility {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return "background";
  }
  return "foreground";
}

export function useSurgePolling<T>({
  enabled,
  resetKey,
  keyStore,
  fetcher,
}: UseSurgePollingOptions<T>): UseSurgePollingResult<T> {
  const [state, dispatch] = useReducer(
    (prev: PollingState<T>, event: PollingEvent<T>) =>
      reducePollingState(prev, event),
    undefined,
    () => createInitialPollingState<T>(getCurrentVisibility()),
  );

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const keyStoreRef = useRef(keyStore);
  keyStoreRef.current = keyStore;

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      dispatch({ type: "setVisibility", visibility: getCurrentVisibility() });
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      };
    }
    return undefined;
  }, []);

  const runOnce = useCallback(async () => {
    if (!enabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    dispatch({ type: "start" });
    try {
      const data = await fetcherRef.current(controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      dispatch({ type: "success", snapshot: data, timestamp: Date.now() });
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return;
      const errorObj =
        err instanceof SurgeError || err instanceof Error
          ? err
          : new SurgeError("NETWORK_ERROR", String(err));
      dispatch({
        type: "error",
        error: errorObj,
        secrets: keyStoreRef.current.getActiveSecrets(),
      });
    }
  }, [enabled]);

  useEffect(() => {
    dispatch({ type: "reset" });
    if (!enabled) {
      abortRef.current?.abort();
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return undefined;
    }

    let cancelled = false;

    const scheduleLoop = async () => {
      await runOnce();
      if (cancelled || !mountedRef.current) return;
      const interval =
        getCurrentVisibility() === "foreground" ? 1_500 : 20_000;
      timerRef.current = setTimeout(() => {
        if (!cancelled) {
          void scheduleLoop();
        }
      }, interval);
    };

    void scheduleLoop();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, resetKey, runOnce]);

  const refresh = useCallback(() => {
    if (enabled) {
      void runOnce();
    }
  }, [enabled, runOnce]);

  return { state, refresh };
}
