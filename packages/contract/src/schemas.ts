import { z } from "zod";

/**
 * Strict schemas for endpoints with fully documented JSON in manual.nssurge.com.
 */
export const TrafficSpeedResponseSchema = z
  .object({
    in: z.number(),
    out: z.number(),
    downloadSpeedHistory: z.array(z.number()),
    uploadSpeedHistory: z.array(z.number()),
  })
  .strict();
export type TrafficSpeedResponse = z.infer<typeof TrafficSpeedResponseSchema>;

export const ExternalPolicySchema = z
  .object({
    name: z.string(),
    group: z.string(),
    identifier: z.string(),
  })
  .strict();

export const PoliciesResponseSchema = z
  .object({
    proxies: z.array(z.string()),
    "policy-groups": z.array(z.string()),
    "external-policies": z.array(ExternalPolicySchema).optional(),
  })
  .strict();
export type PoliciesResponse = z.infer<typeof PoliciesResponseSchema>;

export const CaptureSessionSchema = z
  .object({
    name: z.string(),
    active: z.boolean(),
    createdDate: z.union([z.number(), z.string()]),
    requestCount: z.number().int().nonnegative(),
    size: z.number().nonnegative().optional(),
    source: z.string().optional(),
    startDate: z.union([z.number(), z.string()]).optional(),
    endDate: z.union([z.number(), z.string()]).optional(),
    endReason: z.string().optional(),
    limits: z.unknown().optional(),
    filter: z.unknown().optional(),
  })
  .strict();

export const CaptureSessionsResponseSchema = z
  .object({
    sessions: z.array(CaptureSessionSchema),
  })
  .strict();
export type CaptureSessionsResponse = z.infer<typeof CaptureSessionsResponseSchema>;

/**
 * Tolerant/minimal schemas for read-only endpoints whose full JSON shapes
 * are not printed in manual.nssurge.com (to be locked down after S1 live observation).
 */
export const RequestsRecentResponseSchema = z
  .object({
    requests: z.array(z.record(z.unknown())).optional(),
  })
  .passthrough();
export type RequestsRecentResponse = z.infer<typeof RequestsRecentResponseSchema>;

export const RequestsActiveResponseSchema = z
  .object({
    requests: z.array(z.record(z.unknown())).optional(),
  })
  .passthrough();
export type RequestsActiveResponse = z.infer<typeof RequestsActiveResponseSchema>;

export const TrafficResponseSchema = z
  .object({
    startTime: z.number().optional(),
    interface: z.record(z.unknown()).optional(),
    connector: z.record(z.unknown()).optional(),
  })
  .passthrough();
export type TrafficResponse = z.infer<typeof TrafficResponseSchema>;

export const DevicesResponseSchema = z
  .object({
    devices: z.array(z.record(z.unknown())).optional(),
  })
  .passthrough();
export type DevicesResponse = z.infer<typeof DevicesResponseSchema>;

export const PolicyGroupsResponseSchema = z.record(z.unknown());
export type PolicyGroupsResponse = z.infer<typeof PolicyGroupsResponseSchema>;

export const PolicyGroupSelectResponseSchema = z
  .object({
    policy: z.string(),
  })
  .passthrough();
export type PolicyGroupSelectResponse = z.infer<typeof PolicyGroupSelectResponseSchema>;

export const RulesResponseSchema = z
  .object({
    rules: z.array(z.unknown()).optional(),
    available: z.boolean().optional(),
  })
  .passthrough();
export type RulesResponse = z.infer<typeof RulesResponseSchema>;

export const DnsResponseSchema = z
  .object({
    dnsCache: z.array(z.record(z.unknown())).optional(),
    local: z.array(z.record(z.unknown())).optional(),
  })
  .passthrough();
export type DnsResponse = z.infer<typeof DnsResponseSchema>;

export const EventsResponseSchema = z
  .object({
    events: z.array(z.record(z.unknown())).optional(),
  })
  .passthrough();
export type EventsResponse = z.infer<typeof EventsResponseSchema>;
