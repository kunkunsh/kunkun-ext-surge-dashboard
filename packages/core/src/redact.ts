import { SurgeError } from "./errors.js";

const REDACTED = "[REDACTED]";

const HEADER_X_KEY_RE = /(x-key\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const QUERY_X_KEY_RE = /([?&]x-key=)[^&#\s]+/gi;
const AUTH_BEARER_RE = /(authorization\s*[:=]\s*bearer\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const STANDALONE_BEARER_RE = /(\bBearer\s+)[A-Za-z0-9._~+/=-]+/g;

export function redactString(input: string, secrets: readonly string[] = []): string {
  let out = input;

  // Scrub exact active secrets longest-first to avoid partial fragments
  const sortedSecrets = [...secrets]
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const secret of sortedSecrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join(REDACTED);
    }
  }

  out = out.replace(HEADER_X_KEY_RE, `$1${REDACTED}`);
  out = out.replace(QUERY_X_KEY_RE, `$1${REDACTED}`);
  out = out.replace(AUTH_BEARER_RE, `$1${REDACTED}`);
  out = out.replace(STANDALONE_BEARER_RE, `$1${REDACTED}`);

  return out;
}

function redactErrorRecursive(
  err: Error,
  secrets: readonly string[],
  seen: WeakMap<object, unknown>,
): Error {
  const existing = seen.get(err);
  if (existing instanceof Error) {
    return existing;
  }

  const sanitizedMessage = redactString(err.message, secrets);
  const sanitizedError =
    err instanceof SurgeError
      ? new SurgeError(
          err.code,
          sanitizedMessage,
          err.status !== undefined ? { status: err.status } : undefined,
        )
      : new Error(sanitizedMessage);
  sanitizedError.name = err.name;

  // Preserve custom error fields like code/status if present
  const record = err as unknown as Record<string, unknown>;
  if (typeof record["code"] === "string") {
    (sanitizedError as unknown as Record<string, unknown>)["code"] = record["code"];
  }
  if (typeof record["status"] === "number") {
    (sanitizedError as unknown as Record<string, unknown>)["status"] = record["status"];
  }

  seen.set(err, sanitizedError);

  if (typeof err.stack === "string") {
    sanitizedError.stack = redactString(err.stack, secrets);
  }

  if ("cause" in err && err.cause !== undefined) {
    (sanitizedError as Error & { cause?: unknown }).cause = redactValue(
      err.cause,
      secrets,
      seen,
    );
  }

  if ("errors" in err && Array.isArray((err as { errors?: unknown }).errors)) {
    (sanitizedError as Error & { errors?: unknown[] }).errors = (
      err as { errors: unknown[] }
    ).errors.map((inner) => redactValue(inner, secrets, seen));
  }

  return sanitizedError;
}

function redactValue(
  value: unknown,
  secrets: readonly string[],
  seen: WeakMap<object, unknown>,
): unknown {
  if (typeof value === "string") {
    return redactString(value, secrets);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Error) {
    return redactErrorRecursive(value, secrets, seen);
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    seen.set(value, arr);
    for (const item of value) {
      arr.push(redactValue(item, secrets, seen));
    }
    return arr;
  }
  const obj: Record<string, unknown> = {};
  seen.set(value, obj);
  for (const [k, v] of Object.entries(value)) {
    if (k.toLowerCase() === "x-key" || k.toLowerCase() === "authorization") {
      obj[k] = REDACTED;
    } else {
      obj[k] = redactValue(v, secrets, seen);
    }
  }
  return obj;
}

export function redactSecrets<T>(
  input: T,
  secrets: readonly string[] = [],
): T {
  const seen = new WeakMap<object, unknown>();
  return redactValue(input, secrets, seen) as T;
}
