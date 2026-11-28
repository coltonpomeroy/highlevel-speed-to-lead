import {
  ConfigError,
  LocationGuardError,
  ValidationError,
  buildDashboard,
  buildSampleDashboard,
  clampDays,
  fromCallTracking,
  fromWebForm,
  handleGhlWebhook,
  parsePortalEmail,
  processLead,
  runEscalation,
  type CoreDeps,
  type GhlWebhookEvent,
  type JsonObject,
  type NormalizedLead,
} from "@sooner/core";
import { dashboardHtml } from "./dashboard-ui.ts";
import { buildDeps, loadStaticConfig } from "./deps.ts";
import type { Env, ExecutionContextLike } from "./env.ts";
import { safeEqual, verifyGhlSignature } from "./signature.ts";

const MAX_BODY = 64_000;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

export function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

/** Test seam: lets tests supply deps built around a fake HighLevel API. */
export interface HandlerOptions {
  deps?: CoreDeps;
}

const seenWebhooks = new Map<string, number>();
function alreadySeen(id: string): boolean {
  if (seenWebhooks.has(id)) return true;
  seenWebhooks.set(id, Date.now());
  if (seenWebhooks.size > 500) {
    const oldest = seenWebhooks.keys().next().value;
    if (oldest !== undefined) seenWebhooks.delete(oldest);
  }
  return false;
}
export function resetWebhookDedupe(): void {
  seenWebhooks.clear();
}

async function readBody(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length")) > MAX_BODY)
    throw new ValidationError("Request is too large.");
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ValidationError("Request is too large.");
  return text;
}

function parseJsonObject(text: string): JsonObject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ValidationError("Invalid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new ValidationError("Invalid JSON body.");
  return data as JsonObject;
}

function authorized(request: Request, env: Env, allowOrigin: boolean): boolean {
  const header = request.headers.get("authorization") ?? "";
  const key = header.startsWith("Bearer ") ? header.slice(7) : (request.headers.get("x-ingest-key") ?? "");
  if (env.INGEST_KEY && key && safeEqual(key, env.INGEST_KEY)) return true;
  if (allowOrigin) {
    const origin = request.headers.get("origin");
    const allowed = (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (origin && allowed.includes(origin)) return true;
  }
  return false;
}

async function ingest(
  request: Request,
  env: Env,
  deps: CoreDeps,
  toLead: (text: string, contentType: string, now: Date) => NormalizedLead,
  allowOrigin: boolean,
): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405, { Allow: "POST" });
  if (!authorized(request, env, allowOrigin)) return json({ ok: false, error: "Unauthorized." }, 401);
  const text = await readBody(request);
  const lead = toLead(text, request.headers.get("content-type") ?? "", deps.now());
  const result = await processLead(deps, lead);
  return json({ ok: true, ...result });
}

async function webhook(
  request: Request,
  env: Env,
  deps: CoreDeps,
  ctx?: ExecutionContextLike,
): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405, { Allow: "POST" });
  const raw = await readBody(request);
  const signature = request.headers.get("x-ghl-signature");
  if (env.GHL_WEBHOOK_PUBLIC_KEY) {
    if (!signature || !(await verifyGhlSignature(raw, signature, env.GHL_WEBHOOK_PUBLIC_KEY))) {
      return json({ ok: false, error: "Invalid signature." }, 401);
    }
  } else if (env.ALLOW_UNSIGNED_WEBHOOKS !== "true") {
    return json({ ok: false, error: "Webhook verification key is not configured." }, 503);
  }
  const evt = parseJsonObject(raw) as GhlWebhookEvent;
  if (evt.webhookId && alreadySeen(evt.webhookId)) return json({ ok: true, duplicate: true });
  const work = handleGhlWebhook(deps, evt, { requireUserId: env.RESPONSE_REQUIRE_USER_ID !== "false" }).then(
    (r) => deps.log?.("webhook_handled", { type: evt.type, handled: r.handled, detail: r.detail }),
    (err) =>
      deps.log?.("webhook_failed", {
        type: evt.type,
        error: err instanceof Error ? err.message : String(err),
      }),
  );
  // HighLevel wants a fast 200. Do the work after responding when the runtime allows it.
  if (ctx) ctx.waitUntil(work);
  else await work;
  return json({ ok: true });
}

function dashboardPage(): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return new Response(dashboardHtml(nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

/** Read only metrics. Sample data needs no key. Live data needs the ingest key unless DASHBOARD_PUBLIC is "true". */
async function metrics(
  request: Request,
  env: Env,
  url: URL,
  sample: boolean,
  options: HandlerOptions,
): Promise<Response> {
  if (request.method !== "GET") return json({ ok: false, error: "Use GET." }, 405, { Allow: "GET" });
  const days = clampDays(url.searchParams.get("days"));
  if (sample) {
    const now = options.deps?.now() ?? new Date();
    const config = options.deps ?? loadStaticConfig(env);
    return json(await buildSampleDashboard(config, now, days));
  }
  const keyed = authorized(request, env, false);
  if (env.DASHBOARD_PUBLIC !== "true" && !keyed) return json({ ok: false, error: "Unauthorized." }, 401);
  const deps = options.deps ?? buildDeps(env);
  // Names go only to callers with the key. A public read gets ids and aggregates.
  return json(await buildDashboard(deps, days, { includeNames: keyed }));
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContextLike,
  options: HandlerOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname === "/health") return json({ ok: true, service: "highlevel-speed-to-lead" });
    if (url.pathname === "/dashboard" || url.pathname === "/") {
      return request.method === "GET"
        ? dashboardPage()
        : json({ ok: false, error: "Use GET." }, 405, { Allow: "GET" });
    }
    if (url.pathname === "/api/metrics/sample") return await metrics(request, env, url, true, options);
    if (url.pathname === "/api/metrics") return await metrics(request, env, url, false, options);
    const deps = options.deps ?? buildDeps(env);
    switch (url.pathname) {
      case "/ingest/form":
        return await ingest(request, env, deps, (t, _c, now) => fromWebForm(parseJsonObject(t), now), true);
      case "/ingest/call":
        return await ingest(
          request,
          env,
          deps,
          (t, _c, now) => fromCallTracking(parseJsonObject(t), now),
          false,
        );
      case "/ingest/portal-email":
        return await ingest(
          request,
          env,
          deps,
          (t, ct, now) => {
            const raw = ct.includes("json") ? String(parseJsonObject(t)["raw"] ?? "") : t;
            return parsePortalEmail(raw, now);
          },
          false,
        );
      case "/webhooks/ghl":
        return await webhook(request, env, deps, ctx);
      default:
        return json({ ok: false, error: "Not found." }, 404);
    }
  } catch (err) {
    if (err instanceof ValidationError) return json({ ok: false, error: err.message }, 400);
    if (err instanceof ConfigError || err instanceof LocationGuardError) {
      console.log(JSON.stringify({ event: "config_error", error: err.message }));
      return json({ ok: false, error: "Service is not configured." }, 503);
    }
    console.log(
      JSON.stringify({ event: "unhandled", error: err instanceof Error ? err.message : String(err) }),
    );
    return json({ ok: false, error: "Could not process the request." }, 502);
  }
}

/** Escalation sweep. `options.deps` lets tests use a fake HighLevel API. */
export async function runScheduled(env: Env, options: HandlerOptions = {}): Promise<void> {
  try {
    const deps = options.deps ?? buildDeps(env);
    const report = await runEscalation(deps);
    deps.log?.("escalation_sweep", {
      checked: report.checked,
      escalated: report.escalated.length,
      errors: report.errors.length,
    });
  } catch (err) {
    if (err instanceof ConfigError || err instanceof LocationGuardError) {
      console.log(JSON.stringify({ event: "config_error", error: err.message }));
      return;
    }
    throw err;
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
  /** Cron trigger, every 5 minutes. See wrangler.toml. */
  async scheduled(_event: unknown, env: Env, ctx: ExecutionContextLike): Promise<void> {
    ctx.waitUntil(runScheduled(env));
  },
};
