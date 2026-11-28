# Architecture

## Layers

| Layer       | Package                     | Responsibility                                                                                        |
| ----------- | --------------------------- | ----------------------------------------------------------------------------------------------------- |
| Transport   | `apps/worker`               | HTTP routes, auth, body limits, webhook signature check, cron. No business logic.                     |
| Logic       | `packages/core`             | Normalize, dedupe, route, rotate, timer, escalation, metrics. Depends only on the `GhlApi` interface. |
| HighLevel   | `packages/core/src/ghl`     | `GhlClient` implements `GhlApi` with fetch, timeouts, rate limits and retries.                        |
| Test double | `packages/core/src/testing` | `FakeGhl` implements `GhlApi` in memory, with contacts, tags, custom fields, tasks and search paging. |

Because the logic only sees `GhlApi`, every behavior is tested without a network.

## State

HighLevel is the source of truth. The service keeps almost nothing:

- Tags: `st-waiting`, `st-answered`, `st-escalated`, `st-unassigned`, `st-repeat-inquiry`.
- Custom fields (nine, created by `--ensure-fields`): inbound time, first response time, minutes to
  respond, channel, intent, routing rule, team, agent id, escalated time.
- Round robin counters: memory, or a KV namespace named `ROTATION`.

## Request flow

1. Ingest: parse, normalize, honeypot check, and `processLead`.
2. `processLead` upserts the contact (HighLevel reports whether it was new), handles a repeat inquiry
   (without tags), routes, picks an agent, assigns, adds tags, and writes the custom fields.
3. An outbound message webhook calls `recordFirstResponse`, which computes minutes and swaps tags.
4. The cron calls `runEscalation`. It tags first and creates the task second, and removes the tag if
   the task fails, so a failed run retries on the next tick and a successful one never duplicates.

## Dashboard

`GET /api/metrics?days=N` runs two tag searches (`st-waiting`, `st-answered`), reads each contact's
STL custom fields, keeps leads inside the window, and passes them to `computeMetrics`. It never
writes. `GET /api/metrics/sample` builds the same payload from the fictional seed: leads go through
the real routing rules and round robin in memory, so no HighLevel account is needed. `/dashboard` is
one HTML page with inline script, served with a per request nonce and `default-src 'none'`. Lead
data is written to the page with `textContent` only.

Live metrics need the ingest key unless `DASHBOARD_PUBLIC` is `true`. The payload holds aggregates
and contact ids, no names, emails or phone numbers.

## HighLevel endpoints used

| Call                                          | Status                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| `POST /contacts/upsert`                       | Documented.                                                             |
| `GET` and `PUT /contacts/{id}`                | Documented.                                                             |
| `POST /contacts/{id}/tags`                    | Documented.                                                             |
| `DELETE /contacts/{id}/tags`                  | Follows the documented path. Request body shape not yet confirmed live. |
| `POST /contacts/search`                       | Documented. Cursor paging uses `searchAfter`.                           |
| `POST /contacts/{id}/tasks`                   | Documented.                                                             |
| `GET /users/search`                           | Documented under API version `2023-02-21`, hence a separate setting.    |
| `GET` and `POST /locations/{id}/customFields` | Documented. Creation payload not yet confirmed live.                    |
| `assignedTo` on `PUT /contacts/{id}`          | Follows the contact schema. Not yet confirmed live.                     |

"Not yet confirmed live" means the first run against a demo sub-account is the check. The tests
prove the service sends what this table says, not that HighLevel accepts it.

## Rate limits

HighLevel documents 100 requests per 10 seconds and 200,000 per day per app and location. The client
tracks `X-RateLimit-Remaining` and the interval header, waits before the burst window is spent, and
on a 429 waits for the window. If the daily remaining is 0 it throws `GhlRateLimitError` rather than
holding the request. Private Integration tokens share their counters per location.
