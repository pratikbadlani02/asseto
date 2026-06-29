# Meridian — full-stack crypto-native neobank (demo)

A working, deployable full-stack banking app: **Express + PostgreSQL** backend with
a phone-styled single-page frontend. Money is stored in the database as integer
cents and every balance change is validated and committed server-side inside a
transaction. It ships with a [Render](https://render.com) blueprint so the whole
thing — web service **and** database — can be provisioned in a few clicks.

> **This is a demo.** Funds are simulated. There is **no real blockchain, no real
> money, and no real KYC/AML**. The on-ramp ("Add money"), the card, the cross-
> border "settled on-chain" labels, and the T-Bill "Earn" product are UI
> representations of the architecture described in the companion design docs — they
> are not connected to live rails. The *application logic* (auth, balances,
> transactional integrity, idempotency, validation) is real.

---

## What works end-to-end

- **Register / sign in** with a username + PIN (PIN hashed with bcrypt, JWT session).
- **Balances** read live from Postgres.
- **Send money** to saved recipients — debits your balance, records a transaction.
- **Add money** (simulated on-ramp) — credits your balance.
- **Earn** — move cash to/from a tokenized T-Bill fund balance (kept separate from spendable).
- **Card** — freeze/unfreeze, persisted to the database.
- **Activity** — full transaction history.
- **Idempotency** — money-moving requests carry an `Idempotency-Key`; retries never double-charge.
- **Server-side validation** — you cannot overspend; the API rejects it (the UI never decides balances).

A demo account is seeded automatically: **`pratik` / PIN `1234`**.

---

## Tech stack

| Layer     | Choice                                                        |
|-----------|--------------------------------------------------------------|
| Runtime   | Node.js (≥ 20)                                               |
| API       | Express 4                                                    |
| Database  | PostgreSQL (via `pg`), money as `BIGINT` cents              |
| Auth      | bcryptjs (PIN hashing) + JSON Web Tokens                     |
| Security  | helmet (CSP), express-rate-limit, server-side validation     |
| Frontend  | Vanilla HTML/CSS/JS (no build step), JWT in `localStorage`   |
| Deploy    | Render Blueprint (`render.yaml`)                             |

---

## Project structure

```
meridian/
├── render.yaml            # Render blueprint: web service + Postgres
├── package.json
├── .env.example
├── src/
│   ├── server.js          # Express app, middleware, static serving, boot/migrate
│   ├── db.js              # pg pool, query(), withTransaction(), conditional SSL
│   ├── migrate.js         # idempotent schema + demo seed
│   ├── auth.js            # JWT sign/verify + requireAuth middleware
│   └── routes/
│       ├── auth.js        # POST /register, /login
│       ├── account.js     # GET /me, GET /transactions, POST /card/freeze
│       ├── money.js       # POST /send, /add, /earn  (transactional + idempotent)
│       └── recipients.js  # GET / POST recipients
├── public/
│   ├── index.html         # UI markup + styles
│   └── app.js             # API client + all screen logic
└── scripts/
    └── smoke.js           # end-to-end test (15 assertions)
```

---

## Run locally

You need Node ≥ 20 and a PostgreSQL database.

```bash
# 1. install deps
npm install

# 2. point at your database
cp .env.example .env
#    edit DATABASE_URL and JWT_SECRET in .env

# 3. create the schema + demo user
npm run seed        # runs migrations and seeds pratik/1234
#    (or `npm run migrate` for schema only)

# 4. start
npm start           # http://localhost:3000
```

Run the end-to-end test against a running server:

```bash
npm run smoke       # expects the server on http://localhost:3000
```

---

## Deploy to Render

The blueprint provisions everything; you don't create resources by hand.

1. **Push this repo to GitHub** (or GitLab/Bitbucket).
2. In the Render dashboard: **New + → Blueprint**.
3. Select the repository. Render reads `render.yaml` and shows a plan: one
   **PostgreSQL** database (`meridian-db`) and one **web service** (`meridian`).
4. Click **Apply**. Render will:
   - create the database and inject `DATABASE_URL` into the web service,
   - generate a strong `JWT_SECRET`,
   - run `npm install`, then `npm start`,
   - run the idempotent migration on boot and seed the demo user
     (because `SEED_ON_BOOT=true`).
5. When the service is live, open its URL and sign in with **`pratik` / `1234`**,
   or create a new account.

The health check at `/api/health` confirms the database connection.

### Free-tier caveats
- Free **web services** spin down after ~15 minutes idle; the first request after
  that takes a few seconds to wake.
- Free **Postgres** instances expire after ~90 days. Upgrade the database plan in
  `render.yaml` (`plan: free` → a paid tier) for anything beyond a demo.
- After first boot you can set `SEED_ON_BOOT=false` so it doesn't try to re-seed.

---

## API reference (brief)

All money values are integer **cents**. Authenticated routes require
`Authorization: Bearer <token>`.

| Method | Path                          | Body                                              |
|--------|-------------------------------|---------------------------------------------------|
| GET    | `/api/health`                 | —                                                 |
| POST   | `/api/auth/register`          | `{ username, displayName, pin }`                  |
| POST   | `/api/auth/login`             | `{ username, pin }`                               |
| GET    | `/api/account/me`             | —                                                 |
| GET    | `/api/account/transactions`   | query: `?limit=&before=`                          |
| POST   | `/api/account/card/freeze`    | `{ frozen: bool }`                                |
| POST   | `/api/money/send`             | `{ recipientName, recipientIcon, amountCents }`   |
| POST   | `/api/money/add`              | `{ amountCents }`                                 |
| POST   | `/api/money/earn`             | `{ direction: 'in'｜'out', amountCents }`         |
| GET    | `/api/recipients`             | —                                                 |
| POST   | `/api/recipients`             | `{ name, handle }`                                |

Money-moving `POST`s accept an `Idempotency-Key` header. Re-sending the same key
returns the original result (`"replay": true`) without moving money again.

---

## How the 10 build iterations went

1. **Scaffold + DB** — Express skeleton, `pg` pool, idempotent schema, health check.
2. **Auth** — bcrypt PIN hashing, JWT issuance + `requireAuth` middleware.
3. **Account state API** — `/me`, paginated `/transactions`, card freeze.
4. **Money movement** — `send`/`add` inside row-locking transactions with server-side balance checks.
5. **Idempotency + Earn** — idempotency-key table so retries never double-charge; Earn transfers.
6. **Recipients API** — saved recipients, used by the Send flow.
7. **Server wiring** — helmet CSP, rate limiting, static serving, SPA fallback, migrate-on-boot.
8. **Frontend ↔ API** — real register/login, JWT storage, all data fetched from the backend.
9. **UX states** — loading spinner, error toasts, Face-ID confirm that runs the real API call, logout.
10. **Hardening + tests** — 15-assertion end-to-end smoke test, Render blueprint, `.env.example`, docs.

---

## License

MIT. Built as a learning/portfolio demonstration.
