import type { KvLike } from "@sooner/core";

/** Cloudflare Worker bindings and variables. Secrets are set with `wrangler secret put`. */
export interface Env {
  // HighLevel connection. Same code works for a sandbox sub-account or a paid-plan sub-account.
  GHL_TOKEN?: string;
  GHL_LOCATION_ID?: string;
  GHL_ALLOWED_LOCATION_IDS?: string;
  GHL_BLOCKED_LOCATION_IDS?: string;
  GHL_BASE_URL?: string;
  GHL_API_VERSION?: string;
  GHL_USERS_API_VERSION?: string;
  GHL_COMPANY_ID?: string;
  SAMPLE_TAG?: string;
  // Ingest and webhooks
  INGEST_KEY?: string;
  ALLOWED_ORIGINS?: string;
  GHL_WEBHOOK_PUBLIC_KEY?: string;
  ALLOW_UNSIGNED_WEBHOOKS?: string;
  RESPONSE_REQUIRE_USER_ID?: string;
  // Dashboard: set to "true" to let anyone read /api/metrics without the ingest key (aggregates only).
  DASHBOARD_PUBLIC?: string;
  // Tuning
  ESCALATION_MINUTES?: string;
  FAST_RESPONSE_MINUTES?: string;
  AGENTS_JSON?: string;
  ROUTING_RULES_JSON?: string;
  // Optional KV namespace for round robin state.
  ROTATION?: KvLike;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}
