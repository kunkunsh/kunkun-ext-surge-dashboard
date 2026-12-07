import { SurgeError } from "@surge-dashboard/core";
import type { SurgeRequest, SurgeResponse, SurgeTransport } from "./transport.js";

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

function combineSignals(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new SurgeError("TIMEOUT", `Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel();
      throw new SurgeError(
        "PAYLOAD_TOO_LARGE",
        `Response Content-Length (${declaredLength}) exceeds ${maxBytes} bytes`,
      );
    }
  }

  if (!response.body) {
    const text = await response.text();
    const byteLength = new TextEncoder().encode(text).byteLength;
    if (byteLength > maxBytes) {
      throw new SurgeError(
        "PAYLOAD_TOO_LARGE",
        `Response body (${byteLength}) exceeds ${maxBytes} bytes`,
      );
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new SurgeError(
            "PAYLOAD_TOO_LARGE",
            `Response body exceeded ${maxBytes} bytes limit`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export function createFetchSurgeTransport(
  fetchImpl: FetchLike = globalThis.fetch,
): SurgeTransport {
  if (typeof fetchImpl !== "function") {
    throw new SurgeError("NETWORK_ERROR", "No fetch implementation available");
  }

  return {
    async execute(request: SurgeRequest, externalSignal?: AbortSignal): Promise<SurgeResponse> {
      const { signal, didTimeout, cleanup } = combineSignals(
        request.timeoutMs,
        externalSignal,
      );

      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(request.headers)) {
          headers.set(k, v);
        }

        const response = await fetchImpl(request.url, {
          method: request.method,
          headers,
          redirect: "manual",
          signal,
        });

        if (
          response.type === "opaqueredirect" ||
          (response.status >= 300 && response.status < 400)
        ) {
          await response.body?.cancel();
          throw new SurgeError(
            "REDIRECT_BLOCKED",
            `HTTP redirect (${response.status}) is forbidden`,
            { status: response.status },
          );
        }

        const bodyText = await readBodyWithLimit(response, request.maxResponseBytes);
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          responseHeaders[key.toLowerCase()] = value;
        });

        return {
          status: response.status,
          headers: responseHeaders,
          bodyText,
        };
      } catch (err) {
        if (err instanceof SurgeError) {
          throw err;
        }
        if (didTimeout()) {
          throw new SurgeError(
            "TIMEOUT",
            `Request timed out after ${request.timeoutMs}ms`,
            { cause: err },
          );
        }
        throw new SurgeError(
          "NETWORK_ERROR",
          err instanceof Error ? err.message : "Network request failed",
          { cause: err },
        );
      } finally {
        cleanup();
      }
    },
  };
}
