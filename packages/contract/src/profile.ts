import { z } from "zod";

export const CONTRACT_VERSION = "1.0.0" as const;

export const SURGE_ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN_HOST",
  "REDIRECT_BLOCKED",
  "TIMEOUT",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_ENDPOINT",
  "NETWORK_ERROR",
  "INVALID_PROFILE",
] as const;

export const SurgeErrorCodeSchema = z.enum(SURGE_ERROR_CODES);
export type SurgeErrorCode = z.infer<typeof SurgeErrorCodeSchema>;

export const ProfileSchemeSchema = z.enum(["http", "https"]);
export type ProfileScheme = z.infer<typeof ProfileSchemeSchema>;

/**
 * Non-secret connection profile metadata (DEC-03).
 * Strict schema: rejects any secret/key/token properties.
 */
export const ProfileSchema = z
  .object({
    id: z.string().min(1).max(128),
    label: z.string().min(1).max(128),
    scheme: ProfileSchemeSchema,
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
    allowInsecureRemoteHttp: z.boolean().default(false),
  })
  .strict();

export type Profile = z.infer<typeof ProfileSchema>;
export type ProfileInput = z.input<typeof ProfileSchema>;

export const MAX_RESPONSE_BYTES = 5_000_000 as const;
export const DEFAULT_REQUEST_TIMEOUT_MS = 5_000 as const;
