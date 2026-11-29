# Database and Environment Guide

## MongoDB Atlas setup

1. Create a MongoDB Atlas project and database user with the minimum privileges needed for the
   development database. Do not use an Atlas administrator account as the application user.
2. Restrict the Atlas network access list to the developer's current IP for local work. Avoid
   `0.0.0.0/0` for a real database.
3. Copy `server/.env.example` to `server/.env` and replace the URI placeholders locally. URL-encode
   reserved characters in database usernames/passwords. Never paste the URI into source code,
   screenshots, chat, or a committed file.
4. Start with `npm run dev:server`. `GET /api/v1/health` reports process liveness;
   `GET /api/v1/health/ready` reports whether the MongoDB connection is ready.
5. Back up production data and validate restore procedures before relying on Atlas backups. Public
   free-tier/demo hosting is not automatically appropriate for financial production data.

The server uses Mongoose. When `MONGODB_URI` is present, it connects before opening the HTTP listener.
In local development, the URI can be omitted to run API liveness and non-database tests; readiness is
then `503`. Production configuration requires the URI. Connection errors are logged server-side and
are never returned to API clients. Auto-indexing is enabled outside production and disabled in
production; review production index changes before applying them.

## Environment variables

| Variable                              | Required          | Purpose                                                                                        |
| ------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| `NODE_ENV`                            | No                | `development`, `test`, or `production`; defaults to development                                |
| `HOST`                                | No                | Bind address; defaults to `127.0.0.1`                                                          |
| `PORT`                                | No                | HTTP port; defaults to `4000`                                                                  |
| `MONGODB_URI`                         | Production        | Private Atlas connection URI; optional only for local development without database-backed work |
| `JWT_ACCESS_SECRET`                   | Auth / production | Random secret of at least 32 characters; generate with the command in `server/.env.example`    |
| `AUTH_ACCESS_TTL_SECONDS`             | No                | Access token lifetime; defaults to 900 seconds                                                 |
| `AUTH_REFRESH_TTL_DAYS`               | No                | Refresh token rotation lifetime; defaults to 7 days                                            |
| `AUTH_SESSION_MAX_DAYS`               | No                | Absolute session-family lifetime; defaults to 30 days                                          |
| `BCRYPT_ROUNDS`                       | No                | Password hash cost; defaults to 12, permitted range 10–15                                      |
| `FRONTEND_URL`                        | Email links       | Base URL for customer activation and email-confirmation links; defaults to local Vite frontend |
| `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE` | Production        | SMTP transport settings; production requires a host                                            |
| `SMTP_USER`/`SMTP_PASSWORD`           | No                | Optional SMTP authentication; keep credentials only in local/server secret storage             |
| `SMTP_FROM`                           | Production        | Verified sender address for activation, email confirmation, and notifications                  |
| `CORS_ORIGINS`                        | Production        | Comma-separated deployed browser origins; local origins are rejected in production             |
| `CORS_ORIGINS`                        | No                | Defaults to the two local Vite origins in development                                          |
| `LOG_LEVEL`                           | No                | Pino level; defaults to `info`                                                                 |
| `RATE_LIMIT_WINDOW_MS`                | No                | API rate-limit window in milliseconds; defaults to `60000`                                     |
| `RATE_LIMIT_MAX`                      | No                | Maximum API requests per client/IP per window; defaults to `120`                               |
| `ENABLE_DEV_SEED`                     | No                | Must be explicitly set to `true` along with `NODE_ENV=development` to allow seed fixtures      |

Environment variables are parsed by Zod at startup. In production, missing required database,
authentication, email, and deployed-origin configuration prevents startup. Client environment
values must never contain server credentials.

## Initial collections and ownership

Schemas live beside their owning modules under `server/src/modules`. Mongoose pluralizes collection
names by default.

| Collection           | Initial fields/relationships                                                                                                                                                   | Important indexes                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `users`              | Optional email, password hash (excluded from normal queries), role, account status, first-login change flag                                                                    | Sparse unique normalized email; role/status                                                                  |
| `authSessions`       | User, session family, hashed refresh token, expiry/revocation/rotation metadata                                                                                                | Unique refresh hash; user/active lookup; expiry TTL                                                          |
| `oneTimeTokens`      | User, customer activation/email-change purpose, hashed token, optional target email and expiry                                                                                 | Unique token hash; purpose/expiry lookup; expiry TTL                                                         |
| `employees`          | User reference, display name, optional phone, permissions, status                                                                                                              | Unique user; status/name                                                                                     |
| `customers`          | Immutable unique Customer ID, optional user reference and email/contact, display name/shop details, integer-paise installation charge, assigned employees, status              | Sparse unique Customer ID; user; employee assignments                                                        |
| `customerCounters`   | Atomic global Customer ID sequence                                                                                                                                             | Unique counter document ID                                                                                   |
| `categories`         | Name, PRODUCT/SERVICE kind, active/archived status                                                                                                                             | Unique name/kind; status/kind                                                                                |
| `products`           | Name, PHYSICAL/SERVICE type, category/SKU, description/image URL, integer paise purchase/selling price, physical stock quantity, INR currency, active/inactive/archived status | Sparse unique SKU; category/status                                                                           |
| `plans`              | Name/description, standard or custom duration days, integer paise price, INR currency, status                                                                                  | Name/status                                                                                                  |
| `subscriptions`      | Customer/plan/invoice refs, status, period dates, period number, previous period, idempotency key                                                                              | Customer/status/end; expiry scan; unique renewal key                                                         |
| `subscriptionEvents` | Subscription/user refs, event type, timestamp and metadata                                                                                                                     | Subscription/time; unique expiry reminder date                                                               |
| `invoices`           | Customer/subscription refs, number, source key, dates, immutable product/installation line snapshots, one-time charge marker, discounts/tax and integer-paise totals           | Unique invoice number/source key; customer/date; status/due date; unique sparse installation-charge customer |
| `invoiceCounters`    | Asia/Kolkata monthly invoice-number sequence                                                                                                                                   | Unique period                                                                                                |
| `taxConfigurations`  | Generic label, integer basis-point rate, inclusive/exclusive mode, active state                                                                                                | Active lookup                                                                                                |
| `payments`           | Customer, integer paise, INR, method/status, idempotency key, recorder and normalized UPI reference key                                                                        | Unique idempotency key, UPI reference key, and submission; customer/date; status/date                        |
| `paymentSubmissions` | Customer/invoice, claimed integer paise, UTR/reference key, received date, optional bounded proof image, verifier, status and internal note                                    | Unique transaction reference; verification queue; customer/date                                              |
| `paymentAllocations` | Payment/invoice refs, integer paise, allocator                                                                                                                                 | Unique payment/invoice pair; invoice history                                                                 |
| `refunds`            | Payment ref, integer paise, reason, request/approval users, state                                                                                                              | Payment history; approval queue                                                                              |
| `notifications`      | User, in-app/email channel, type/status, schedule, attempts, delivery timestamps/error code, deduplication key                                                                 | User/status/date; delivery queue; unique deduplication key                                                   |
| `auditLogs`          | Actor, action, entity ref, request ID, metadata                                                                                                                                | Entity history; actor history                                                                                |
| `webhookEvents`      | Historical provider event ID/type and processing status                                                                                                                        | Unique provider/event ID; legacy historical data                                                             |
| `razorpayOrders`     | Historical customer/invoice, idempotency key, provider IDs, integer-paise amount, checkout state                                                                               | Existing indexes retained; no active gateway routes                                                          |

Password hashes use bcrypt and are excluded from normal Mongoose projections. Access JWTs are short
lived; refresh secrets are opaque, rotate on use, and only their SHA-256 hashes are stored. Session
families have an absolute expiry. Customer activation and email-change tokens are random, single-use,
and stored only as one-way hashes. Previously issued password-reset token records are inert because
no public reset endpoint consumes them. Customer accounts use Customer ID login and may omit email.
Password resets are performed manually by Admin; employees and customers can change only their own
password after current-password verification.

### Customer ID backfill

Back up the database and pause customer/account writes before deploying the Customer ID and
Customer-login changes. Run `npm run migrate:customer-ids` with the target `MONGODB_URI` configured.
The idempotent script preserves existing IDs (including the original no-hyphen format), assigns IDs
to profiles missing one, advances the atomic counter beyond existing IDs, creates the sparse unique
Customer ID index, upgrades the unique user-email index to sparse, and uppercases existing customer
names and invoice customer-name snapshots. The script does not create customer login accounts;
authorized staff provision each legacy profile using `POST /api/v1/customers/:customerId/activation`
after migration. Verify migration completion and indexes before resuming writes. Do not delete or
recreate the counter collection; gaps in the sequence are harmless.

Amounts are represented in integer paise. Schema indexes are declared close to the models. Cross-
document consistency, authorization, immutable transaction workflows, and business validation belong
in services and will be implemented with their feature phases; a Mongoose reference alone is not an
authorization or integrity check. GST applicability and actual tax fields/calculations remain pending
client/accountant confirmation.

### UPI payment index rollout

Back up the database before enabling customer UPI submissions. Production disables Mongoose
auto-indexing, so create the following indexes before deploying the feature; do not run `syncIndexes`
or drop historical Razorpay collections:

```javascript
db.payments.createIndex(
  { referenceKey: 1 },
  { unique: true, sparse: true, name: 'payments_reference_key_unique' },
);
db.payments.createIndex(
  { submissionId: 1 },
  { unique: true, sparse: true, name: 'payments_submission_unique' },
);
db.paymentsubmissions.createIndex(
  { referenceKey: 1 },
  { unique: true, name: 'payment_submissions_reference_unique' },
);
db.paymentsubmissions.createIndex(
  { status: 1, createdAt: 1 },
  { name: 'payment_submissions_verification_queue' },
);
db.paymentsubmissions.createIndex(
  { customerId: 1, createdAt: -1 },
  { name: 'payment_submissions_customer_date' },
);
```

The two new sparse `payments` indexes do not rewrite or remove legacy records. If an index already
exists under another name, inspect its key/options and reconcile it deliberately rather than
dropping financial history. The `paymentSubmissions` collection is created on first submission.

### Installation-charge index rollout

Customer installation charges are stored in paise. Existing customer documents without the new
field are treated as ₹0 by the API; no customer or invoice history backfill is required. Production
disables automatic index creation, so apply the invoice index before deploying the feature:

```javascript
db.invoices.createIndex(
  { installationChargeCustomerId: 1 },
  { unique: true, sparse: true, name: 'invoices_installation_charge_customer_unique' },
);
```

The field is populated only on an issued invoice that includes the one-time installation line.
Drafts do not reserve the charge; issuing a draft rechecks for an existing charge within the
transaction. Voiding an unpaid invoice releases the marker without changing its historical lines,
amounts, or payment records. Catalogue products/services and all existing invoice snapshots remain
in place; removing the customer-facing My products view does not remove billing data.

## Development seed safeguard

`npm run seed:dev` can insert two categories labelled `DEMO ONLY` for local catalogue development.
It creates no users, customers, passwords, payments, or invoices. It refuses to run unless both
`NODE_ENV=development` and `ENABLE_DEV_SEED=true` are set and a MongoDB URI is configured. Disable
the flag again after the one-time run. Never point a development seed at production data.

## API and error conventions

- API base path: `/api/v1`; health endpoints are `/health` and `/health/ready`.
- Validate body, query, and path input with Zod middleware before controllers call services.
- Controllers only translate HTTP input/output; services own workflows; Mongoose models define
  storage, validation, and indexes.
- Errors use `{ "error": { "code": "...", "message": "..." } }`. Validation errors may include
  safe field paths. Server errors never expose stacks, credentials, or raw database errors.
- Helmet, configured-origin credentialed CORS, request IDs, redacted structured request logs, and
  API rate limits apply centrally.

Customer UPI payments use the static UPI ID and QR asset documented in the
[Business Decision Log](business-decisions.md). The exact client-supplied image is stored at
`client/public/images/virtual-raksha-kavach-upi-qr.jpeg`. Payment screenshots are optional
JPEG/PNG/WebP bytes stored privately
with their submission and limited to 2 MB; retrieval always requires authenticated ownership or
payment-verification permission.
