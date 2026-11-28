# Live verification log

Run on 2026-11-28 against a free HighLevel developer sandbox sub-account that holds only fictional
data ("Red River Sample Realty (fictional)"). The client was configured with an allow list naming that
one location and a block list naming the business account, and refuses anything else. Calls used a
Private Integration token with contacts, conversations, opportunities and custom field and tag scopes
(read and write), plus conversation messages, users and locations (read).

## Request shapes

| Shape                                                                         | Result                                                                                                                                                                                                                                                                                             | What changed in the code                                                                                                                                                 |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /locations/{id}/customFields` with `{name, dataType, model: "contact"}` | **Works.** 201. The response holds `customField.id` and `fieldKey` `contact.stl_<name>`, which is what the field map expects. Re running `--ensure-fields` creates nothing.                                                                                                                        | None.                                                                                                                                                                    |
| `PUT /contacts/{id}` with `customFields: [{id, fieldValue}]`                  | **Works** for text and numeric fields. Reads back as `{id, value}`.                                                                                                                                                                                                                                | None.                                                                                                                                                                    |
| Clearing a field with `fieldValue: ""`                                        | **Works.** The value is removed, for text and numeric fields.                                                                                                                                                                                                                                      | `minutes_to_respond` is now cleared for a returning contact too (it was left alone before).                                                                              |
| `PUT /contacts/{id}` with `assignedTo`                                        | **Validated by HighLevel.** A user id that is not in the location gets a 400 `User ... does not exist in this location` and the **whole** update is rejected. **Positive path not verified**: the sandbox has no users (`GET /users/` returns an empty list), so there was nobody valid to assign. | Assignment is now its own call after the custom fields, wrapped so a bad user id is reported as `assignmentError` and never loses the lead's tracking.                   |
| `DELETE /contacts/{id}/tags` with `{tags: [...]}`                             | **Works.** 200, response `{tags, tagsRemoved}`. Removing a tag the contact lacks is a 200 no-op.                                                                                                                                                                                                   | None.                                                                                                                                                                    |
| `DELETE /contacts/{id}`                                                       | **Works.** 200 `{succeeded: true}`. A missing contact is a **400** `Contact not found`, not a 404.                                                                                                                                                                                                 | Cleanup treats "not found" as already gone instead of an error.                                                                                                          |
| `POST /contacts/search` with a `tags eq` filter                               | **Works, and returns `customFields` as `{id, value}`**, with a cursor in `searchAfter`. But the index **lags by several seconds**: a search made about 15 seconds after a write still showed the old tags and no custom fields, and was correct after about 20 seconds.                            | Escalation no longer trusts search tags: it rules leads out with the hit, then confirms on `GET /contacts/{id}` before creating a task. The dashboard documents the lag. |
| `GET /users/search`                                                           | **Needs a `companyId`** (422 without it). A location level token has none. `GET /users/?locationId=` works without it.                                                                                                                                                                             | `searchUsers` uses `/users/` unless `GHL_COMPANY_ID` is set.                                                                                                             |
| `Version: v3` header                                                          | Accepted on every endpoint used. `2021-07-28` and `2023-02-21` are accepted too.                                                                                                                                                                                                                   | None.                                                                                                                                                                    |

## End to end checks (Worker under `wrangler dev`, pointed at the sandbox)

| Check                                                                         | Result                                                                                                                                   |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--ensure-fields`, run twice                                                  | Created nine fields, then reported all present.                                                                                          |
| `--apply` (100 fictional leads)                                               | 100 created, 97 answered, 3 waiting, no errors (second and third runs).                                                                  |
| `POST /ingest/form`, `/ingest/call`, `/ingest/portal-email` with the fixtures | All routed to the expected team by the real rules. The honeypot post got a 400 and created nothing. A request without the key got a 401. |
| Same form posted twice while the first lead was still waiting                 | Second post returned `repeat`, same contact, original clock kept.                                                                        |
| Cron sweep (`/__scheduled`)                                                   | Escalated the waiting leads: tagged `st-escalated` and created a task. Running it again created no second task.                          |
| `POST /webhooks/ghl` with a local outbound SMS payload                        | Stamped the first response and swapped to `st-answered`. A retry with the same `webhookId` was ignored.                                  |
| `GET /api/metrics` and `/dashboard`                                           | Live numbers matched the seed (by agent counts and medians), and match the sample dashboard before the fixture leads were added.         |
| `--cleanup --yes`                                                             | Found and deleted 103 contacts tagged `sample-data`. A throwaway contact without the tag survived an earlier cleanup.                    |

## Other findings

- **Rate limits in the sandbox are lower than the public docs:** 25 requests per 10 seconds and 10,000
  per day (`X-RateLimit-Max: 25`, `X-RateLimit-Limit-Daily: 10000`). The client reads these headers, so
  it throttled itself without a single 429. Loading 100 fictional leads takes about 7 minutes.
- **One request timed out in the first seed run** (15 second abort). The client now retries timeouts and
  network errors for calls that are safe to repeat (reads, upsert, update, tag add and remove, delete).
  Task creation is not retried.
- **One contact from that first run ended up in a mixed state** (tagged waiting and repeat inquiry, but
  with a first response time). I could not reproduce it. The sample data was wiped with `--cleanup --yes`
  and reloaded, and the second run had no errors. Treat this as an open question, not a fixed bug.
- HighLevel fills in a contact's `businessName` from the email domain, so every `example.com` contact
  shows "Internet Assigned Numbers Authority (IANA)" as its business. It is harmless and a little funny.
- The first ingest test reused phone numbers that the seed also used, so a fixture lead rewrote a seeded
  lead (the pipeline correctly started a new cycle for a returning contact). Fixtures now use area code
  539 and a test keeps them apart from the seed.

## What is still not verified

- Assigning a contact to a real user. It needs a user in the sandbox location.
- Anything on the webhook side: signature verification used a locally generated key pair, and no
  HighLevel webhook was pointed at the Worker, so `OutboundMessage` and `InboundMessage` payload shapes
  are still from the docs.
- Pipelines and opportunities. The service does not use them, so the sandbox having no pipeline did not matter. The dashboard reads tags and custom fields, not opportunities.
