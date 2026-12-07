import { ProfileSchema, type Profile } from "@surge-dashboard/contract";
import type { ProfileStorage } from "./types.js";

const STORAGE_KEY = "surge-dashboard.profiles.v1";

export const DEFAULT_LOCAL_PROFILE: Profile = ProfileSchema.parse({
  id: "local-default",
  label: "Local Machine",
  scheme: "http",
  host: "127.0.0.1",
  port: 6171,
  allowInsecureRemoteHttp: false,
});

/**
 * Strips any unexpected fields and validates every profile through ProfileSchema
 * so no secret/key/token property can ever be persisted or loaded.
 */
export function sanitizeProfilesForStorage(raw: unknown): Profile[] {
  if (!Array.isArray(raw)) return [];
  const valid: Profile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const candidate = item as Record<string, unknown>;
    const parsed = ProfileSchema.safeParse({
      id: candidate.id,
      label: candidate.label,
      scheme: candidate.scheme,
      host: candidate.host,
      port: candidate.port,
      allowInsecureRemoteHttp: candidate.allowInsecureRemoteHttp ?? false,
    });
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  return valid;
}

export function createSafeProfileStorage(
  initialFallback: readonly Profile[] = [DEFAULT_LOCAL_PROFILE],
): ProfileStorage {
  return {
    loadProfiles(): Profile[] {
      try {
        if (typeof globalThis.localStorage === "undefined") {
          return [...initialFallback];
        }
        const raw = globalThis.localStorage.getItem(STORAGE_KEY);
        if (!raw) return [...initialFallback];
        const parsed = sanitizeProfilesForStorage(JSON.parse(raw));
        return parsed.length > 0 ? parsed : [...initialFallback];
      } catch {
        return [...initialFallback];
      }
    },
    saveProfiles(profiles: readonly Profile[]): void {
      try {
        if (typeof globalThis.localStorage === "undefined") return;
        const sanitized = profiles.map((p) =>
          ProfileSchema.parse({
            id: p.id,
            label: p.label,
            scheme: p.scheme,
            host: p.host,
            port: p.port,
            allowInsecureRemoteHttp: p.allowInsecureRemoteHttp,
          }),
        );
        globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
      } catch {
        // Ignore storage quota or restricted context errors
      }
    },
  };
}

export function createMemoryProfileStorage(
  initial: readonly Profile[] = [DEFAULT_LOCAL_PROFILE],
): ProfileStorage {
  let state = sanitizeProfilesForStorage(initial);
  return {
    loadProfiles(): Profile[] {
      return [...state];
    },
    saveProfiles(profiles: readonly Profile[]): void {
      state = sanitizeProfilesForStorage(profiles);
    },
  };
}
