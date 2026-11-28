/**
 * HighLevel connection settings, read from environment variables so the same code runs against
 * a developer sandbox sub-account or a sub-account on a paid agency plan.
 */
export interface GhlConfig {
  baseUrl: string;
  token: string;
  locationId: string;
  /** Header value for most endpoints. Current docs say `v3`. */
  apiVersion: string;
  /** Header value for `/users/search`, which is documented under `2023-02-21`. Only used with a company id. */
  usersApiVersion: string;
  companyId?: string;
  /** If non empty, locationId must be in this list or the client refuses to start. */
  allowedLocationIds: string[];
  /** locationId must not be in this list. Put any production location ids here. */
  blockedLocationIds: string[];
  /** Tag added to every contact the service creates, so a reset only touches demo data. */
  sampleTag: string;
  requestTimeoutMs: number;
  maxRetries: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class LocationGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocationGuardError";
  }
}

type Env = Record<string, unknown>;

function str(env: Env, key: string): string | undefined {
  const v = env[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function list(env: Env, key: string): string[] {
  return (str(env, key) ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Refuses to run against a location that is not explicitly allowed. This is the safety net. */
export function assertLocationAllowed(locationId: string, allowed: string[], blocked: string[]): void {
  if (!locationId) throw new LocationGuardError("GHL_LOCATION_ID is required.");
  if (blocked.includes(locationId)) {
    throw new LocationGuardError("This location id is on the blocked list. Refusing to run.");
  }
  if (allowed.length > 0 && !allowed.includes(locationId)) {
    throw new LocationGuardError("This location id is not on GHL_ALLOWED_LOCATION_IDS. Refusing to run.");
  }
}

export function loadGhlConfig(env: Env): GhlConfig {
  const token = str(env, "GHL_TOKEN");
  const locationId = str(env, "GHL_LOCATION_ID");
  if (!token)
    throw new ConfigError("GHL_TOKEN is required (Private Integration token or OAuth access token).");
  if (!locationId) throw new ConfigError("GHL_LOCATION_ID is required.");
  const allowedLocationIds = list(env, "GHL_ALLOWED_LOCATION_IDS");
  const blockedLocationIds = list(env, "GHL_BLOCKED_LOCATION_IDS");
  assertLocationAllowed(locationId, allowedLocationIds, blockedLocationIds);
  return {
    baseUrl: (str(env, "GHL_BASE_URL") ?? "https://services.leadconnectorhq.com").replace(/\/+$/, ""),
    token,
    locationId,
    apiVersion: str(env, "GHL_API_VERSION") ?? "v3",
    usersApiVersion: str(env, "GHL_USERS_API_VERSION") ?? "2023-02-21",
    companyId: str(env, "GHL_COMPANY_ID"),
    allowedLocationIds,
    blockedLocationIds,
    sampleTag: str(env, "SAMPLE_TAG") ?? "sample-data",
    requestTimeoutMs: Number(str(env, "GHL_TIMEOUT_MS") ?? 15000),
    maxRetries: Number(str(env, "GHL_MAX_RETRIES") ?? 2),
  };
}
