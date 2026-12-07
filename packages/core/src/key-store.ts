import { SurgeError } from "./errors.js";

// Rejects ASCII C0 control chars (0x00-0x1F) including CR/LF/NULL, and DEL (0x7F).
const KEY_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const INSPECT_SYMBOL = Symbol.for("nodejs.util.inspect.custom");

export function validateApiKey(key: string): string {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new SurgeError("UNAUTHORIZED", "API key must be a non-empty string");
  }
  if (KEY_CONTROL_CHAR_RE.test(key)) {
    throw new SurgeError(
      "UNAUTHORIZED",
      "API key contains forbidden CR, LF, null, or control characters",
    );
  }
  return key;
}

/**
 * Volatile in-memory store for Surge X-Key credentials (DEC-03).
 * Never persists to disk or web storage, and redacts itself on serialization/inspect.
 */
export class SessionKeyStore {
  readonly #keys = new Map<string, string>();

  setKey(profileId: string, rawKey: string): void {
    if (!profileId || KEY_CONTROL_CHAR_RE.test(profileId)) {
      throw new SurgeError("INVALID_PROFILE", "Invalid profileId for SessionKeyStore");
    }
    const validKey = validateApiKey(rawKey);
    this.#keys.set(profileId, validKey);
  }

  getKey(profileId: string): string | undefined {
    return this.#keys.get(profileId);
  }

  hasKey(profileId: string): boolean {
    return this.#keys.has(profileId);
  }

  clearKey(profileId: string): void {
    this.#keys.delete(profileId);
  }

  clearAll(): void {
    this.#keys.clear();
  }

  getActiveSecrets(): readonly string[] {
    return Array.from(this.#keys.values());
  }

  toJSON(): string {
    return "[REDACTED]";
  }

  toString(): string {
    return "[SessionKeyStore: REDACTED]";
  }

  [INSPECT_SYMBOL](): string {
    return "[SessionKeyStore: REDACTED]";
  }
}
