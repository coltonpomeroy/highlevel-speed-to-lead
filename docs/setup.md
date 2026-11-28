# Setup

## 1. Get a demo sub-account

Use a sub-account that holds only fictional data. Two options, and the code does not care which:

**A. Free developer sandbox.** Create a HighLevel developer account, then a sandbox sub-account. HighLevel
documents one sandbox per developer account, up to two sub-accounts in it, valid for up to six months.

**B. A sub-account on a paid plan.** Create a new sub-account named something like
"Demo (fictional data)". Check your plan's sub-account allowance first, since extra ones can cost money.

Do not use a sub-account that has real contacts, pipelines or automations.

## 2. Create a token

In the demo sub-account, create a Private Integration (Settings, Private Integrations) with scopes for
contacts (read and write), users (read), custom fields (read and write), and tasks or calendar
(read and write). Copy the token once. An OAuth access token also works, because the client only sends a
bearer token.

## 3. Configure

```bash
cp .env.example .env
```

Fill in `GHL_TOKEN`, `GHL_LOCATION_ID` and `GHL_ALLOWED_LOCATION_IDS` (the same location id). If you have
another account you must never touch, put its location id in `GHL_BLOCKED_LOCATION_IDS`.

## 4. Create fields and load the seed

```bash
npm run seed                      # dry run
npm run seed -- --ensure-fields   # nine STL custom fields
npm run seed -- --apply           # about 100 fictional leads, tagged sample-data
```

To make assignment visible, add each demo user's HighLevel user id to `config/agents.json`.
The sandbox starts with no users in the location, and HighLevel rejects an id that is not in the
location (the lead is still tracked, and the result carries an `assignmentError`). Without ids, leads are routed and tracked but the contact owner stays
empty.

## 5. See the dashboard

```bash
npm run dev
```

Open `http://localhost:8787/dashboard`. "Sample data" works with no HighLevel connection. Switch to
"Live" and enter your `INGEST_KEY` to read the demo sub-account (or set `DASHBOARD_PUBLIC=true`).

## 6. Deploy the Worker

```bash
cd apps/worker
npx wrangler secret put GHL_TOKEN
npx wrangler secret put INGEST_KEY
npx wrangler secret put GHL_WEBHOOK_PUBLIC_KEY
npx wrangler deploy
```

Set `GHL_LOCATION_ID` and `GHL_ALLOWED_LOCATION_IDS` in `wrangler.toml` `[vars]`. Then in HighLevel add a
webhook to `https://<your-worker>/webhooks/ghl` for `OutboundMessage` and `InboundMessage`, and paste
HighLevel's public key into the secret above. Point your web form at `/ingest/form`.

For durable round robin, create a KV namespace and uncomment the `ROTATION` binding in `wrangler.toml`.

## Cleaning up

Every contact the service creates carries the `sample-data` tag.

```bash
npm run seed -- --cleanup          # dry run: counts contacts tagged sample-data
npm run seed -- --cleanup --yes    # deletes them
```

Cleanup needs `GHL_ALLOWED_LOCATION_IDS`, re reads each contact and only deletes it if the tag is still
present. You can also delete the whole sandbox.
