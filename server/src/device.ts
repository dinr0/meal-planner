// Per-device anonymous isolation (ARCHITECTURE.md §9).
//
// Every install generates an anonymous device ID (crypto.randomUUID,
// stored in localStorage on the device — see client/src/device.ts) and
// sends it on every POST /actions call as the X-Device-Id header. The
// server scopes ALL user-owned data by that ID: account/subscription
// state, free-import counters, user recipes, cookbooks, plan entries,
// and grocery items. Seeded/shared catalog content (the World Top 100
// recipes + cookbook) has device_id NULL and is visible to every device.
//
// Policy for requests with no (or a malformed) device ID: REJECT with
// 400 DEVICE_ID_REQUIRED. We do NOT silently assign one server-side:
// a client that failed to persist an assigned ID would get a fresh,
// empty account on every request and silently lose its data. Failing
// closed makes a broken client obvious instead of silently sharing or
// losing state.
//
// The one reserved non-UUID value is "system": the identity the daily
// server-side crons send (addRecipe / seedWorldCookbook / backfill) so
// catalog writes land as shared content (device_id NULL) instead of
// belonging to a phantom device. "system" is not a user account —
// handlers that read per-device state under it get an isolated,
// normally-empty system account, exactly like any other device.
import type { Request } from "express";

export const DEVICE_HEADER = "x-device-id";
export const SYSTEM_DEVICE_ID = "system";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface DeviceContext {
  /** The validated device ID from the header ("system" for cron calls). */
  deviceId: string;
  /** True only when deviceId === "system" (server-side catalog cron). */
  isSystem: boolean;
}

/** Validate the X-Device-Id header. Returns null when it is missing or
 *  malformed — the caller must reject the request (400
 *  DEVICE_ID_REQUIRED), never fall back to shared state. */
export function parseDeviceId(req: Request): DeviceContext | null {
  const raw = req.headers[DEVICE_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id === SYSTEM_DEVICE_ID) return { deviceId: id, isSystem: true };
  if (!UUID_RE.test(id)) return null;
  return { deviceId: id, isSystem: false };
}

/** The device_id to store for a row this caller creates: null (shared
 *  catalog) for the system identity, the device's own ID otherwise. */
export function ownedDeviceId(ctx: DeviceContext): string | null {
  return ctx.isSystem ? null : ctx.deviceId;
}
