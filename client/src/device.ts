// Anonymous per-device ID (ARCHITECTURE.md §9).
//
// Generated once on first launch (crypto.randomUUID), stored in
// localStorage on the device, and sent as the X-Device-Id header on
// every /actions call (see api.ts). The server scopes ALL user-owned
// data by this ID — account/subscription, free-import counters, recipes,
// cookbooks, plan entries, grocery items — so two installs never see
// each other's data. The seeded World Top 100 catalog is shared and is
// visible regardless of device ID.
//
// Reinstall / clear-storage behaviour is deliberate: a fresh install
// generates a fresh ID and therefore starts with a fresh, empty account
// (free tier, 0 imports used, no recipes/plans of its own). There is no
// sign-in and no way to recover a previous install's data from a new ID
// — that is the privacy trade-off of anonymous device identity, and the
// deploy runbook / Play data-safety answers say so.

const STORAGE_KEY = "meal-planner-device-id";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function generateUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  // Fallback for WebViews without crypto.randomUUID: UUID v4 from
  // crypto.getRandomValues.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Returns this install's anonymous device ID, generating and persisting
 *  it on first call. Never returns an empty or malformed ID: a stored
 *  value that fails validation is replaced. */
// Fallback when localStorage is unavailable (private mode, etc.): one
// in-memory ID per page load, cached in this module. Without the cache,
// every getDeviceId() call would mint a fresh UUID and each request
// would land on a different empty account — even within one session.
let memoryId: string | null = null;
function getMemoryId(): string {
  if (!memoryId) memoryId = generateUuid();
  return memoryId;
}

export function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && UUID_RE.test(stored.trim())) {
      return stored.trim();
    }
  } catch {
    // localStorage unavailable — fall through to the in-memory ID. The
    // install still works for this session, but its data will not
    // survive a reload; that is strictly better than sharing state.
    return getMemoryId();
  }
  const id = generateUuid();
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage failed — the in-memory ID still isolates this session.
    return getMemoryId();
  }
  return id;
}
