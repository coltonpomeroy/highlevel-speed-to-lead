# HighLevel Speed to Lead

[![CI](https://github.com/coltonpomeroy/highlevel-speed-to-lead/actions/workflows/ci.yml/badge.svg)](https://github.com/coltonpomeroy/highlevel-speed-to-lead/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

> **All data in this repo is fictional.** The brokerage ("Red River Sample Realty"), the agents,
> the leads, the emails (`example.com`) and the phone numbers (`555-01xx`) are made up. Nothing
> here is a real person or a real account.

A speed to lead service for real estate brokerages running on [HighLevel](https://www.gohighlevel.com/).
It takes leads from a web form, Zillow style portal emails and call tracking, cleans and dedupes them,
puts them in HighLevel, assigns an agent by rules and then round robin, starts a response clock, and
escalates any lead nobody has touched after N minutes.

It is the HighLevel sibling of [salesforce-speed-to-lead](https://github.com/coltonpomeroy/salesforce-speed-to-lead),
with the same rules and the same tests, built on the HighLevel API v2 and webhooks and deployed as a
Cloudflare Worker.

Built by [Sooner Tech Solutions](https://soonertechsolutions.com), Oklahoma City.

## Verification status (read this first)

- **Verified in automated tests:** 165 tests pass against a stateful in memory fake of the HighLevel API,
  including a 200 lead bulk test. Typecheck, lint, format and a Cloudflare dry run pass in CI.
- **Verified live (2026-11-28):** the service ran against a free HighLevel developer sandbox that holds
  only fictional data. Custom field creation, field updates and clearing, tag add and remove, contact
  search, contact delete, the three ingest routes, the dashboard API and `--cleanup --yes` all worked.
  Several request shapes differed from the docs or from my assumptions, and the code was changed to match.
  Details are in [docs/live-verification.md](docs/live-verification.md).
- **Still not verified:** assigning a contact to a real user (the sandbox has none), and HighLevel's own
  webhook payloads (signature checks use a local key pair).
- **Safety:** the HighLevel client refuses to start unless the location is on an allow list, and it
  refuses any location on a block list. Seed writes need an explicit allow list. See
  [Never point this at a live account](#never-point-this-at-a-live-account).

## What it does

| Capability           | How it works                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Multi channel ingest | `POST /ingest/form`, `/ingest/call` and `/ingest/portal-email` normalize each channel into one lead shape. Form posts include a honeypot field.                                                                                     |
| Dedupe               | Leads that share an email or phone, even through a third lead that bridges them, merge into one. The earliest timestamp wins, because the clock starts at first contact.                                                            |
| Upsert               | `POST /contacts/upsert`. Tags are added in a separate call, because tags sent on upsert overwrite the contact's existing tags.                                                                                                      |
| Rule based routing   | Rules match on channel, intent and ZIP prefix, lowest `sortOrder` first. Rules and agents live in `config/*.json` and can be overridden with env.                                                                                   |
| Round robin          | Fair rotation inside the matched team. State is in memory or in a Cloudflare KV namespace. If no rule matches, all active agents share the lead and the result says so.                                                             |
| Response timer       | The `st-waiting` tag and the `STL Inbound At` field start the clock. An outbound message webhook from a person stamps the first response and swaps the tag to `st-answered`. Internal comments and automated messages do not count. |
| Escalation           | A cron every 5 minutes finds `st-waiting` leads older than N minutes, tags them `st-escalated` and creates a high priority task for the assigned agent. Safe to re run.                                                             |
| Repeat inquiries     | A contact who writes again while still waiting keeps the original clock and agent. A contact who was already answered starts a new cycle.                                                                                           |
| Webhook safety       | `X-GHL-Signature` (Ed25519) is verified over the raw body. Retries are deduped by `webhookId`. With no key configured the endpoint fails closed.                                                                                    |
| Rate limits          | Reads HighLevel's `X-RateLimit-*` headers, spaces calls before the 10 second burst window runs out, and retries a 429 after the window. A spent daily limit throws instead of hanging.                                              |

## Architecture

```mermaid
flowchart LR
  F[Web form] --> I
  P[Portal email] --> I
  C[Call tracking] --> I
  I[Worker: ingest] --> N[Normalize and dedupe]
  N --> U[Upsert contact]
  U --> R[Route by rules]
  R --> RR[Round robin]
  RR --> T[Tag and start clock]
  T --> HL[(HighLevel)]
  HL -- OutboundMessage webhook --> W[Worker: webhook]
  W --> S[Stamp first response]
  S --> HL
  HL -- tag search, read only --> D[Worker: /api/metrics]
  D --> UI[Dashboard page]
  CR[Cron every 5 min] --> E[Escalate stale leads]
  E --> HL
```

More detail in [docs/architecture.md](docs/architecture.md).

## What is in the box

```
.
├── apps/
│   ├── worker/          Cloudflare Worker: routes, dashboard page, signature check, cron, wrangler.toml
│   └── seed/            Seed CLI: load and clean up fictional leads (dry run by default)
├── packages/
│   └── core/            Everything with logic
│       ├── src/ghl/     HighLevel client, rate limiter, API interface
│       ├── src/testing/ In memory fake of HighLevel used by the tests
│       └── test/        Unit and bulk tests
├── config/              Fictional agents, routing rules, settings
├── fixtures/            Fictional portal emails, call payloads, forms, webhooks, seed leads
├── docs/                Architecture, setup, screenshots
└── .github/workflows/   CI
```

## Setup

You need Node 22.7 or newer.

```bash
npm ci
npm test            # no HighLevel account needed
npm run seed        # prints the seed plan, writes nothing
```

To run it against HighLevel you need a **demo sub-account**, never a live business account. Either of
these works, because the client is configured only through environment variables:

- the free HighLevel developer sandbox, or
- a sub-account on a paid plan.

Full steps are in [docs/setup.md](docs/setup.md). The short version:

```bash
cp .env.example .env              # fill in the demo token and location id
npm run seed -- --ensure-fields   # creates the nine STL custom fields
npm run seed -- --apply           # loads the fictional leads
npm run dev                       # local Worker, then open http://localhost:8787/dashboard
```

## Configure

| Variable                                                                     | Purpose                                                                   |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `GHL_TOKEN`                                                                  | Private Integration token or OAuth access token (sent as a bearer token). |
| `GHL_LOCATION_ID`                                                            | The demo sub-account.                                                     |
| `GHL_ALLOWED_LOCATION_IDS`                                                   | Allow list. Seed writes refuse to run without it.                         |
| `GHL_BLOCKED_LOCATION_IDS`                                                   | Block list. Always wins over the allow list.                              |
| `GHL_BASE_URL`, `GHL_API_VERSION`, `GHL_USERS_API_VERSION`, `GHL_COMPANY_ID` | API details. Defaults follow the public docs.                             |
| `SAMPLE_TAG`                                                                 | Tag added to every contact the service creates (default `sample-data`).   |
| `INGEST_KEY`                                                                 | Key for the ingest routes.                                                |
| `ALLOWED_ORIGINS`                                                            | Browser origins allowed to post the web form without a key.               |
| `GHL_WEBHOOK_PUBLIC_KEY`                                                     | HighLevel's webhook public key (PEM).                                     |
| `ESCALATION_MINUTES`, `FAST_RESPONSE_MINUTES`                                | Thresholds (defaults 10 and 5).                                           |
| `AGENTS_JSON`, `ROUTING_RULES_JSON`                                          | Replace the bundled fictional agents and rules.                           |

Agents have no HighLevel user id until you add one. Until then leads are still tracked and routed, but
HighLevel's contact owner is not set.

## Tests

```bash
npm test              # 165 tests, about half a second
npm run test:coverage
npm run typecheck && npm run lint && npm run format:check
```

What is covered: normalization of every channel, transitive dedupe, routing rules, round robin
fairness over 200 parallel and 200 sequential leads, the full pipeline (new, repeat, returning,
unassigned, fallback), first response stamping, escalation (including task failure rollback and
paging past 100 leads), webhook signatures with a real Ed25519 key pair, rate limit handling, the
location guard, the dashboard data and routes (including a check that the sample dashboard matches what the real pipeline produces for the same leads), the dashboard page's security headers, cleanup, and the seed data.

## Screenshots

The dashboard on fictional sample data (`/dashboard`, no HighLevel connection):

![Lead response dashboard on sample data](docs/screenshots/dashboard-sample.png)

The same dashboard in Live mode, reading the free HighLevel sandbox (fictional contacts only):

![Lead response dashboard reading a HighLevel sandbox](docs/screenshots/dashboard-live.png)

## Never point this at a live account

The safeguards are in code, not only in this README:

1. `GhlClient` throws at construction if the location is on `GHL_BLOCKED_LOCATION_IDS` or missing
   from `GHL_ALLOWED_LOCATION_IDS`.
2. `npm run seed -- --apply` refuses to run unless `GHL_ALLOWED_LOCATION_IDS` is set.
3. Every contact the service creates carries the `sample-data` tag so seeded rows are easy to find
   and remove.

## Known limits

- Round robin state in KV is read then written, so two simultaneous leads can occasionally pick the
  same agent. In memory it is exact. A Durable Object would make it exact in production.
- HighLevel's contact search lags behind writes by several seconds (seen live), so the dashboard can briefly show a lead as waiting right after it was answered. Escalation confirms on the contact itself before it acts. The dashboard reads up to 2,000 tracked leads per tag, which is fine for a demo and would need a cache for a large account.
- The sandbox allows 25 requests per 10 seconds and 10,000 per day. The client throttles itself from the response headers, so loading the 100 lead seed takes about 7 minutes.
- Cleanup deletes contacts. It only touches contacts that still carry the sample tag, and it needs the same allow list as seeding, but run it as a dry run first.
- HighLevel does not send a `Retry-After` header, so a 429 waits the documented 10 second window.

## Want this in your brokerage?

This is a working reference, not a product. If you want speed to lead, routing and response reporting
running in your own HighLevel account, [Sooner Tech Solutions](https://soonertechsolutions.com) builds
and tunes it for real estate teams.

## License

MIT, see [LICENSE](LICENSE).
