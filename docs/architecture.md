# Architecture

## Product baseline

- Product: Virtual Raksha Kavach business management system
- Platform: responsive web application only; Android is out of scope
- Users: Admin, Employee, Customer
- UI language: English
- Currency: INR, displayed as ₹; store monetary amounts as integer paise
- Business timezone: Asia/Kolkata
- Brand tokens: black `#111111`, red `#C8102E`, white `#FFFFFF`, soft neutral background `#F5F5F6`;
  success `#16845B`, warning `#B86A12`, danger `#B42318` remain semantic status colors. The supplied
  brand logo is `client/public/virtuallogo.jpeg`.

## System shape

Use a modular monolith: one TypeScript Express REST API, split by business capability, and one
React/TypeScript client. The client calls the versioned API. Local Vite development proxies `/api`
to Express; production hosting may route the same path to the API. MongoDB Atlas and Mongoose
provide persistence; local development can omit the URI for API liveness and isolated tests.

```mermaid
flowchart LR
  Browser[React + TypeScript client] -->|HTTPS REST /api/v1| API[Express modular monolith]
  API --> Services[Validation and business services]
Services --> DB[(MongoDB Atlas via Mongoose)]
  Browser -->|UTR and proof submission| API
  Customer[Customer] --> UPI[Customer UPI app]
```

## Repository boundaries

- `client/src/app`: application providers and router
- `client/src/components`: reusable presentation and layout components
- `client/src/features`: feature-owned screens, API calls, hooks, schemas, and tests
- `client/src/lib`: shared client utilities and API primitives
- `server/src/config`: validated environment and infrastructure configuration
- `server/src/middleware`: authentication, authorization, validation, and error handling
- `server/src/modules`: routes, controllers, services, schemas, and models grouped by capability
- `server/src/jobs`: scheduled subscription and reminder work
- `server/src/utils`: cross-module server helpers
- `docs`: architecture, API, decision log, and delivery plan

Controllers translate HTTP to service calls. Services own business rules and transactional
operations. Mongoose models own persistence shape and indexes. Frontend feature modules call the
API through shared transport utilities; UI visibility is never a security control.

## Planned data relationships

```mermaid
erDiagram
  User ||--o| Customer : profile
  User ||--o| Employee : profile
  Employee }o--o{ Customer : assignment
  Category ||--o{ Product : categorizes
  Plan ||--o{ Subscription : selected
  Customer ||--o{ Subscription : owns
  Subscription ||--o{ SubscriptionEvent : history
  Customer ||--o{ Invoice : billed
  Invoice ||--|{ InvoiceItemSnapshot : contains
  Customer ||--o{ Payment : pays
  Payment ||--o{ PaymentAllocation : allocates
  Employee ||--o| EmployeeCompensation : has
  Employee ||--o| EmployeeBankDetails : has
  Employee ||--o{ SalaryPayment : receives
  Invoice ||--o{ PaymentAllocation : receives
  Payment ||--o{ Refund : may_have
  User ||--o{ Notification : receives
  User ||--o{ AuditLog : acts
  WebhookEvent }o--o| Payment : may_update
```

Employee compensation, bank and UPI payout details, and salary payments use separate collections and
APIs from customer invoices and payments. Bank account numbers use AES-256-GCM encryption at rest and
are only decrypted for an authenticated Admin response; Employee responses expose the masked suffix.
Employees can submit bank details and a separate UPI ID once; Admin updates and salary/payment state
changes are audited. Admin salary UPI payments must use the employee's saved UPI recipient. Salary
payments are unique per Employee/month and are never deleted. A payment becomes Paid only after an
Admin confirms a completed transfer with date, method and UTR. Configure `BANK_DETAILS_ENCRYPTION_KEY`
(at least 32 characters) for stable encryption. If omitted, the JWT access secret is used as the key
source, so bank ciphertext must be migrated before rotating that secret.

Salary accrues for the calendar month and is due for settlement by the 1st of the following month. Admin records salary instalments and advances only after the real transfer. Advances are separately classified, auditable cash outflows; the next salary cycle applies the prior cycle's remaining advance credit against gross monthly salary before showing the amount still payable. Any unused credit carries forward. Salary cycles are prepared in month order to prevent a late advance from bypassing an already prepared next cycle. This is a manual settlement workflow; it does not initiate bank transfers automatically.

Relationships are initial schema definitions and indexes, not finalized business workflows. Important invariants:

- `User` holds login identity and status; Customer and Employee hold role-specific profiles.
- Customer profiles use an immutable, globally unique `VRK-000001` customer number. Email is
  optional contact information; customer login uses the Customer ID and password.
- Each customer has a configurable non-negative installation charge stored as integer paise. It is
  only billed when an authorized staff member adds it to an invoice, and an issued charge is
  recorded as a one-time invoice snapshot.
- Catalogue products use PHYSICAL/SERVICE types, INR integer-paise purchase/selling prices,
  non-negative physical stock, optional HTTPS image URLs, and active/inactive/archived states.
- Product and category changes are recorded in audit history. Invoice line item name/price fields
  are snapshots; catalogue edits never rewrite existing invoices.
- Customer-to-employee assignment supports multiple employees and one primary employee.
- Invoice items retain immutable snapshots so later catalogue edits do not rewrite history.
- Payment allocation is a separate record: one payment may cover multiple invoices, and an invoice
  may receive multiple payments. Unallocated excess remains customer advance.
- Subscription periods and renewal/cancellation events remain historical records.
- Customer creation requires an active subscription plan and start date. The period and price are
  calculated from the plan and snapshotted on the subscription; the existing subscription workflow
  generates an unpaid invoice. Plan changes are scheduled as a linked next period, so historic
  subscription and invoice snapshots remain intact. Employees need both customer-creation and
  subscription-assignment permissions to create customers.
- Audit and webhook-event IDs are unique where required to support traceability and deduplication.

## Financial and subscription invariants

- Consolidated subscription statements reference existing issued balance records. Their stable
  `SUB-` numbers identify the linked set of periods, and they do not post additional charges.
  Source dates and tax snapshots are preserved. Balance and payment status follow successful
  allocations and processed refunds. New unpaid periods produce a new statement reference while
  existing statement references and receipts stay available. New payments use the latest
  overlapping statement. Submissions already awaiting review retain their original source scope.
- Approved statement payments are allocated to source periods in chronological order by default.
  Administrators can specify the allocation at approval with a recorded reason. Payment, approval,
  period allocations and receipt balance snapshots are saved in one transaction.

- Referral onboarding transactionally saves the customer, unique referral identity, sponsored
  installation, and usual paid subscription. Each referral queues a separate complimentary month
  for the referrer. The subscription job processes pending rewards and resumes paid billing after
  free coverage, including paid periods already scheduled by legacy referrals.

- Store amounts as integer paise; do not use binary floating-point arithmetic for money.
- Payment balance is derived from invoices, allocations, credits, and approved refunds; a manually
  edited balance is not the source of truth.
- Default allocation is FIFO by oldest outstanding invoice. Admin/authorized employees can choose
  invoice allocations. Partial payments are supported.
- Successful payment records are not silently edited or deleted. Corrections use auditable reversal
  or refund entries. Refunds require admin approval.
- Invoice numbers use an atomic monthly counter in Asia/Kolkata. Invoice lines preserve name and
  unit-price snapshots; catalogue lines use current server values while customer installation
  lines use the explicitly submitted amount.
- Installation charges are separate invoice lines; a unique invoice marker prevents a second
  active issued charge for the same customer. Voiding an unpaid invoice preserves its snapshots
  and releases the one-time billing marker.
- Manual CASH and bank-transfer payments use a unique idempotency key. Payment, allocation,
  stock, invoice-status, and audit mutations are committed together in a MongoDB transaction.
- Customer UPI submissions remain pending until an authorized Admin or assigned Employee verifies
  the received amount. Only approved submissions create a UPI ledger entry and invoice allocation.
  Transaction references are unique; screenshots are private, optional, and size-limited.
- Refund requests reserve both payment and invoice allocation capacity. Rejection releases the
  reservation; approval records a processed refund without mutating the original payment row.
- PDF invoices and receipts are generated from persisted snapshots and payment allocations.
- Payment recording and verification are idempotent. Customer-submitted amounts and screenshots are
  claims only; staff-confirmed amounts determine ledger entries. Legacy provider transaction
  records and webhook history remain preserved without active gateway endpoints.
- Renewal before expiry extends from the current expiry. Renewal after expiry starts from the new
  payment/activation date. Grace period is configurable. Cancellation does not automatically refund.
- GST/tax calculation supports future inclusive/exclusive pricing configuration, but actual rates,
  applicability, rules, and legally compliant invoice output remain blocked pending client/accountant
  confirmation. See the [Business Decision Log](business-decisions.md).

## Access and security boundaries

- Roles: Admin, Employee, Customer. Backend authorization checks role, explicit permission,
  customer ownership, and employee assignment for every protected record operation.
- Employees start with no module permissions. Only Admin routes can list employees, change employee
  profiles or permission sets, change account status, and manually set employee/customer passwords.
  Employees and customers may change only their own password after current-password verification.
  Public forgot-password and token-based password-reset routes are unavailable. Password changes are
  bcrypt-hashed, audited, and revoke the target account's active sessions. Employee profile views are
  read-only; employee self-edit routes are not exposed. Deactivation synchronizes Employee and User
  status, revokes active sessions, and retains audit and financial history.
- Customer profile fields are read-only in the Customer Portal. Staff edits require
  `customers:update`; installation-charge changes additionally require
  `installation-charges:update`. Customer and employee names are normalized to uppercase by backend
  persistence rules. Customer deactivation suspends the linked User and revokes active sessions.
- Customer identity is derived from the authenticated principal, never an arbitrary request
  `customerId`.
- Authentication uses a short-lived JWT access cookie plus a rotating opaque refresh cookie. Both
  are HttpOnly, SameSite Strict, and Secure in production. Refresh secrets and one-time links are
  stored only as hashes. A server-validated HMAC-bound CSRF token is required for cookie-authenticated
  state changes. Staff sessions have idle and absolute time limits. Customer sessions renew through
  a persistent refresh cookie and remain revocable server-side.
- Email is the login identifier for Admin and Employee accounts; Customer accounts use Customer ID
  and password. Admins can create customer profiles with login credentials. Employees with
  `customers:create` can create customer profiles without login credentials; Admin can grant login
  access separately. Customer first-time account activation links remain single-use and valid for 24
  hours. Customer email remains optional. Employee-created customers are assigned to that Employee
  as primary.
- Cookie-based state changes require CSRF protection; production requires HTTPS, strict CORS,
  security headers, input validation, rate limits, secret management, and least-privilege database
  access.
- No credentials or secrets belong in frontend `VITE_` configuration. Development uses no real
  customer data.

## API and integrations

- REST base: `/api/v1`; current foundation endpoints: `GET /api/v1/health` (process liveness) and
  `GET /api/v1/health/ready` (database readiness).
- Module groups: auth/users, customers, employees, products/services/categories, plans,
  subscriptions, invoices, payments/allocations/refunds, ledger, notifications, reports, settings,
  audit logs, and retained historical webhook events.
- Customer UPI payments use the client-provided static QR at
  `client/public/images/virtual-raksha-kavach-upi-qr.jpeg`, UPI ID
  `virtualrakshakavach@aubank`, and payee `VIRTUAL RAKSHA KAVACH`. The server generates a payment
  link from the current invoice outstanding balance. Customer claims remain pending until staff
  verification; the 30-minute message is an expected window, not an approval deadline. Do not
  crop, distort, or replace the supplied QR. Legacy Razorpay transaction data remains historical
  only. Email and in-app reminders are initial channels; SMS/WhatsApp depend on later provider and
  consent decisions.
- Customer records are staff-provisioned, soft-archived, employee-assignment scoped, and exposed to
  customers only through an authenticated profile linked to their session. Invitation tokens are
  stored hashed, single-use, and expire after 24 hours. Email changes for linked customer login
  accounts require a 24-hour confirmation link and revoke existing sessions after confirmation;
  contact emails on records without login can be edited directly by authorized staff. Email remains
  optional for Customer ID/password login.
- Full route scope is in [API Specification](api-specification.md); unapproved request payloads and
  tax behavior are intentionally not invented here.

## Quality and deployment

- Frontend: Vitest and React Testing Library for components and user flows.
- Backend: Jest or Vitest with Supertest for APIs and business rules; use an isolated test database
  when persistence is introduced.
- Cover role/ownership boundaries, FIFO/partial/advance allocations, payment submission review and
  idempotency, subscription date boundaries, refund approvals, reconciliation, report totals, and notification
  deduplication/delivery retries.
- Keep local, staging/demo, and production configuration separate. Free-tier services may have
  limits and are for public demonstration only unless suitability is reviewed.
- Production readiness requires TLS, secret configuration, monitoring, automated backups and
  restore validation, migration/reconciliation procedure, rollback plan, and client sign-off.
- No live payment activation or public production deployment without explicit client approval.

## Backend foundation details

- Express middleware order is request logging, Helmet headers, allowlisted credentialed CORS, bounded
  JSON/urlencoded parsing, API rate limiting, versioned routers, not-found handling, then centralized
  errors.
- Mongoose connects before the listener when `MONGODB_URI` is configured. It may be omitted in local
  development so liveness can be checked; readiness returns `503` until MongoDB is connected. It is
  required in production.
- Schema indexes are declared with each model. Development enables automatic index creation;
  production disables auto-indexing so index changes can be reviewed and applied deliberately.
- See [Database and Environment Guide](database-and-environment.md) for local setup, collections,
  index notes, API conventions, and development seed safeguards.
