# Deployment

TEMT is one repository with three parts that build from the root: the shared calculator (`packages/calculator`), the static web app (`apps/web`) and the Express API (`apps/api`). The web app calls the API at `/api` on its own origin, so the account session cookie is always first-party. Everything runs on free plans; the paid upgrades worth having are listed in the README.

## Render

[`render.yaml`](../render.yaml) is a Render Blueprint with two free services:

| Service | Runtime | Build | Serves |
| --- | --- | --- | --- |
| `temt-iimb-sample` | Static site (global CDN) | `npm ci --include=dev && npm run build:web` | `apps/web/out`, with security headers and a Content-Security-Policy |
| `temt-iimb-api` | Node, Singapore, free plan | `npm ci --include=dev && npm run build:api` | `npm run start --workspace=@temt/api`, health check `/api/health` |

The static site rewrites `/api/*` to the API service, so the browser only ever talks to `https://temt-iimb-sample.onrender.com`. Both services deploy automatically when GitHub Actions passes on `main`.

### Keeping accounts permanently (the cloud database)

Saving needs an account: guests can use every part of TEMT, but their work stays in memory for the visit and moves into their account if they sign in or sign up before leaving. Accounts and each organisation's workspace live in Postgres. Without `DATABASE_URL` the API falls back to Node's built-in SQLite in memory: accounts work, but they reset whenever the free API restarts or sleeps, and `/api/health` reports `"persistent": false`. (The earlier Supabase project no longer exists, so the database is set up fresh.)

**Recommended: Neon, free plan** (1 GB of storage and 100 compute-hours a month per project; it sleeps after 5 idle minutes and wakes on the next request, and the data is never paused or deleted):

1. Sign up at [neon.com](https://neon.com) and create a project named `temt`, Postgres 16 or later, region **AWS Asia Pacific (Singapore)** to sit next to the Render API.
2. On the project dashboard click **Connect**, keep **Connection pooling** on and copy the connection string. It looks like `postgresql://neondb_owner:<password>@ep-<name>-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require`.
3. In Render, open **temt-iimb-api → Environment**, add `DATABASE_URL` with that string and save. Render redeploys the API, which creates its tables on first start.
4. `https://temt-iimb-sample.onrender.com/api/health` should then report `"accounts": { "storage": "postgres", "persistent": true }`.

**Alternatives**, all through the same `DATABASE_URL`:

- *Render Postgres* (Basic-256mb, about US$6 a month plus storage): create it in the same Singapore region and use its **Internal Database URL**. Render's free Postgres is deleted after 30 days, so it is not suitable.
- *Supabase*: use the **Session pooler** URI from **Connect** (Render has no IPv6, so the direct `db.<ref>.supabase.co` address will not connect). Free projects pause after a week without activity; the Pro plan (US$25 a month) does not.

The API uses the Postgres connection only, with no REST URL or API keys. `sslmode` and `channel_binding` in the string are honoured; connections are encrypted, and an optional `DATABASE_CA_CERT` variable verifies the provider's certificate as well. TEMT's tables live in their own `temt` schema with row-level security turned on, so a provider's public Data API roles see nothing. New columns are added on start-up, so an existing database is upgraded in place. CI runs the account tests against a real Postgres service on every push.

Other API settings are in the Blueprint: `ALLOWED_ORIGINS` (exact extra origins allowed to call the API cross-origin), `TRUST_PROXY_HOPS` and `NODE_ENV`. The free API sleeps after 15 minutes idle and takes about a minute to wake; the web app keeps working meanwhile because every calculation runs in the browser.

## Local development

```sh
npm ci
cp apps/web/.env.example apps/web/.env.local   # points the web app at http://localhost:3001
npm run dev
```

The API stores local accounts in a SQLite file under `apps/api/.data/accounts` (ignored by Git). To check the production build exactly as Render serves it, with the same headers and CSP:

```sh
npm run build
node scripts/preview-server.mjs
```

Then run the browser suite from `video/`: `BASE=http://localhost:3000 npx tsx scripts/e2e.ts`.

## Security model

- Passwords: scrypt with a per-user salt; cost parameters are stored with each hash.
- Sessions: 256-bit random tokens in `HttpOnly`, `SameSite=Lax` cookies (`__Host-` prefixed and `Secure` in production); only a SHA-256 of the token is stored. Sessions expire after 30 days and can be revoked from the Account page.
- Cross-site requests: state-changing calls must carry the `X-TEMT-Client` header and come from the site's own origin or an allow-listed one.
- SQL: every query uses bound parameters; the test suite sends injection payloads through each input.
- Abuse: per-IP rate limits, plus a database-backed lockout after repeated failed sign-ins for an email.
- Uploads: workspace sync accepts gzip up to 4 MB and rejects anything that expands beyond 40 MB.

## Verification

GitHub Actions checks source data, types, tests (engine, API, accounts and web) and both builds on every push; Render deploys only after it passes. Confirm a deployment by opening `/api/health` on the site and running the browser suite against the live URL.
