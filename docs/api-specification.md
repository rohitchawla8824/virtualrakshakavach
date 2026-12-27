# API Specification

## Public website enquiries

`POST /api/enquiries` accepts JSON from configured public website origins. It requires
`fullName`, an Indian `mobileNumber` (normalized to `+91XXXXXXXXXX`), `propertyType`, `location`,
`serviceInterest` and `consent: true`. Optional fields are `email`, `companyName`,
`numberOfCameras` (null or 1–10,000), `selectedPlan` (public plan ID), and `message`.
It returns HTTP 201 with `{ "success": true, "enquiryId": "VRK-ENQ-2026-000001" }`
after the enquiry and active-admin in-app notifications are committed to portal Atlas.
A UUID in the optional `Idempotency-Key` header can be reused with identical data after
an uncertain response. The route is rate limited and requires no portal credentials.

### Enquiry workspace

Routes below use `/api/v1/enquiries`. All require an active staff session. Mutations
require the portal CSRF token. The employee's current database grants are checked each request.

| Method and path | Action |
| --- | --- |
| `GET /` | Search and paginate 25 records using `q`, `from`, `to`, `employee`, `status`, `priority`, `property`, `view`, `page`, and `sort` |
| `GET /stats` | Counts using the current user's enquiry scope |
| `GET /:id` | Details and activity history for an authorized reference |
| `PATCH /:id` | One explicit action: `assign`, `status`, `priority`, `note`, `follow-up`, `site-visit`, or `archive` |
| `POST /:id/convert` | Validate the existing customer form, check duplicates, create and link a customer |
| `GET /employees` | Admin-only eligible assignees |
| `GET /export` | Admin-only CSV for current filters, up to 10,000 records |
| `GET /notifications` | Authorized, due notifications and unread count for the current user |
| `POST /:id/read` | Mark due notifications for the reference read for the signed-in user |
| `GET /events` | Authenticated change stream with no enquiry data in event payloads |

Employee Management exposes seven enquiry grants. `enquiries:view` is required for all
employee access and limits records to the employee's assignments unless
`enquiries:view-all` is also granted. Conversion also requires the existing customer
creation and subscription assignment grants. Assignment, priority, archive and CSV export
are admin-only. Customer sessions cannot access this workspace.

The portal stores enquiries, yearly counters and per-user notices in `publicenquiries`,
`enquirysequences` and `enquirynotices` in its existing MongoDB database. Startup creates
the indexes and fills CRM defaults on earlier website enquiries. Scheduled notifications
are persisted with UTC due times and deterministic recipient keys. The portal displays
dates in Asia/Kolkata. Company email is queued transactionally through the existing
notification delivery job and retried independently of submission.

Set `ADMIN_NOTIFICATION_EMAIL` and `PORTAL_URL` on the portal server alongside the existing
SMTP settings. Keep this configuration server-side. Set `VITE_PORTAL_API_URL` in the public
website build and add its browser origin to the portal server's `CORS_ORIGINS`. The Pages
proxy forwards the unversioned public creation route to the portal backend.

## Base and current behavior

The REST API will use `/api/v1`. The only implemented business-independent endpoint in the current
foundation is:

### `GET /api/v1/health`

Returns HTTP `200` when the Express process is responding.

```json
{
  "status": "ok",
  "service": "virtual-raksha-kavach-api",
  "timestamp": "2026-11-15T00:00:00.000Z"
}
```

This is a process liveness check; it does not claim that a database, payment gateway, or other
downstream service is ready.

### `GET /api/v1/health/ready`

Returns `200` when MongoDB is connected and `503` when it is unavailable or not configured. The
response identifies dependency state without including a connection URI or database error details.

## Implemented authentication endpoints

All routes below use `/api/v1/auth`. Access and refresh tokens are delivered only in HttpOnly
cookies; neither token is returned in JSON. Authenticated state-changing requests require the
`x-csrf-token` header. Access is checked against the active user and session records on every request.

| Method and path                              | Access                                      | Behavior                                                                                                    |
| -------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `POST /auth/login`                           | Public, rate limited                        | Admin/Employee email and password login; returns safe user data and a CSRF token; sets auth cookies         |
| `POST /auth/customer/login`                  | Public, rate limited                        | Customer ID/password login; returns safe user data and a CSRF token; sets access and refresh cookies        |
| `POST /auth/logout`                          | Refresh cookie + CSRF when a session exists | Revokes the current login family and clears auth cookies                                                         |
| `POST /auth/refresh`                         | Refresh cookie + CSRF                       | Rotates the refresh secret and issues a new access cookie                                                   |
| `GET /auth/csrf`                             | Refresh cookie                              | Returns a session-bound CSRF token and, for staff, the idle deadline as remaining milliseconds              |
| `POST /auth/activity`                        | Admin/Employee refresh cookie + CSRF        | Records recent browser activity for the current session and returns its updated idle deadline               |
| `GET /auth/me`                               | Authenticated                               | Returns the database-backed active user, role, and server-loaded employee permissions                       |
| `POST /auth/change-password`                 | Authenticated + CSRF                        | Changes only the signed-in user's password after current-password verification; audits and revokes sessions |
| `POST /auth/invitations/accept`              | Public, one-time invitation token           | Accepts a customer activation link, sets the initial password, activates the account and opens session      |
| `PATCH /auth/users/:userId/status`           | Admin + CSRF                                | Activates a suspended account or suspends an account and revokes sessions                                   |
| `POST /employees`                            | Admin + `users:invite` + CSRF               | Creates an employee with email login and a hashed temporary password                                        |
| `GET /employees`                             | Admin                                       | Returns paginated employee profiles, access status and granted permissions                                  |
| `PATCH /employees/:employeeId`               | Admin + CSRF                                | Updates employee name, phone and allowlisted permissions; records changed values in the audit log           |
| `PATCH /employees/:employeeId/status`        | Admin + CSRF                                | Activates/deactivates profile and account; deactivation revokes active sessions                             |
| `POST /employees/:employeeId/password-reset` | Admin + CSRF                                | Sets a 6–12 character password directly, audits the reset and revokes employee sessions                     |

Customer self-registration is disabled. Admins and Employees with `customers:create` create customer
profiles. Employees can create customer profiles only; they cannot create, reset, or manage customer
passwords. Admins may create customer login credentials and can set a 6–12 character password
directly for an existing customer account. Customer activation links remain available for first-time
account setup and are distinct from password reset. Customer login uses the immutable Customer ID, so
email is not required. Public forgot-password and token-based password-reset endpoints are unavailable.
Admins communicate manually set passwords to users through a secure channel. Authenticated employees
and customers may change only their own password after current-password verification. All password
changes are bcrypt-hashed, audited, and revoke the target user's active sessions.

The auth session response includes a non-credential session family key for same-session logout synchronization across tabs. An optional matching `sessionKey` on logout prevents a delayed request from clearing a newer login. Logout clears browser authentication cookies, and authenticated responses use `Cache-Control: no-store`.

Access JWTs default to 15 minutes for all roles. Staff refresh tokens default to 7 days with an
absolute session family limit of 30 days. Refresh rotates the opaque token. Rotated credentials
cannot obtain a new access token. Production cookies require HTTPS and use Secure, HttpOnly and
SameSite Strict flags.
Admin and Employee sessions expire after 600 seconds without reported user activity. Protected requests
and refreshes enforce the deadline. Loading a page, checking CSRF, and rotating refresh tokens do not
extend it. The activity endpoint accepts an elapsed event age in milliseconds from 0 to 60,000. The
server uses its own clock and only lets the age move the effective event time earlier. Sessions that
predate this policy use the stored session timestamp as their initial activity time.

Customer sessions have no inactivity timer or fixed family deadline. The portal renews access
automatically while the customer's refresh cookie is retained. The refresh cookie and credential
roll forward for up to 400 days per renewal, subject to browser cookie retention. Existing valid
customer sessions switch to the rolling lifetime on their next refresh. Logout, account suspension
and credential changes still revoke access.

Unknown paths return HTTP `404` with a stable error code and safe message. Unexpected errors return
HTTP `500` without stack traces or secret values in the response.

## Employee salary endpoints

Salary records are separate from customer invoices, payment submissions and ledger allocations. All
state-changing routes require authenticated session-bound CSRF. Salary is stored as integer paise.
Unique employee/month indexing prevents duplicates. Employees can only read their own salary and add
their own bank details once; only Admin can set salary, update bank details, prepare or confirm
payments, and view full account numbers. Employee responses contain only masked account numbers.
Paid receipts are available to Admin and the owning Employee only. There is no delete route. Confirming
a transfer records an audit entry and queues an in-app employee notification.

| Method and path                                    | Access                   | Behavior                                                                                                                                                    |
| -------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /salary/overview?month=YYYY-MM`               | Admin                    | Monthly, paid and pending totals with per-employee rows                                                                                                     |
| `GET /salary/employees/:employeeId?month=YYYY-MM`  | Admin                    | Compensation history, applicable monthly salary, payout details and payment history                                                                         |
| `PUT /salary/employees/:employeeId/monthly-salary` | Admin + CSRF             | Appends a change with `monthlySalaryPaise`, `effectiveDate` and optional `reason`                                                                           |
| `PUT /salary/employees/:employeeId/bank-details`   | Admin + CSRF             | Saves encrypted bank details; audited                                                                                                                       |
| `PUT /salary/employees/:employeeId/upi-id`         | Admin + CSRF             | Adds or updates the employee's UPI ID; audited                                                                                                              |
| `POST /salary/employees/:employeeId/payments`      | Admin + CSRF             | Creates the month's single Pending salary record                                                                                                            |
| `PATCH /salary/payments/:salaryId/confirm`         | Admin + CSRF             | Confirms completed transfer with date, method and UTR, audits and notifies employee                                                                         |
| `GET /salary/payments/:salaryId/receipt.pdf`       | Admin or owning Employee | Downloads paid salary receipt                                                                                                                               |
| `GET /salary/me`                                   | Employee                 | Returns caller's current and previous salary, change history, monthly payment status, pending balance and payment history, along with masked payout details |
| `POST /salary/me/bank-details`                     | Employee + CSRF          | Adds caller's bank details once; no employee update/delete endpoint                                                                                         |
| `POST /salary/me/upi-id`                           | Employee + CSRF          | Adds caller's UPI ID once; Admin can update it                                                                                                              |
| `GET /salary/me/payments/:salaryId/receipt.pdf`    | Owning Employee          | Downloads own paid receipt                                                                                                                                  |

Entering a UTR does not verify payment. Admin must confirm the transfer was actually completed
before a Pending salary record changes to Paid.

The salary month is the accrual cycle. Settlement is due by the 1st of the next month. `POST
/salary/employees/:employeeId/payments` creates the cycle and applies the previous cycle's remaining
advance credit to it. `PATCH /salary/payments/:salaryId/confirm` accepts `paymentType: "SALARY"`
(default) for a salary instalment up to the remaining amount, or `paymentType: "ADVANCE"` for an
advance confirmed after the actual transfer. Advance entries do not mark salary as paid; they are
carried as credit and applied to the next prepared month. A cycle cannot be prepared out of order,
and a historical advance is rejected after a later cycle exists. All amounts, carry-forward
adjustments, and payment entries are audited and remain separate from customer finance records.

The preparation request accepts `month` and derives the immutable gross snapshot from the rate
effective at month-end. Confirmation requires `utrNumber` (a recorded payment reference for cash).
Fully paid months reject all confirmation requests, including advances.

## Customer management endpoints

All customer routes require an active session and validate input with Zod. State-changing routes
require the session-bound `x-csrf-token`. Customer list and detail responses never include login
passwords, session identifiers, or invitation/reset tokens.

| Method and path                                                                       | Access                                                             | Behavior                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /customers`                                                                      | Admin; Employee with `customers:read`                              | Search by Customer ID, customer/shop name, shop address, email or phone; includes the configured installation charge and billing status; Employees see assigned customers only.                                                                                                                                                           |
| `POST /customers`                                                                     | Admin; Employee with `customers:create` and `subscriptions:assign` | Requires an active `subscriptionPlanId` and ISO `subscriptionStartsAt`; creates the customer, first subscription period, immutable plan/amount snapshot, and unpaid subscription invoice using existing subscription rules. Only Admin may include login credentials; Employee-created profiles are assigned to that Employee as primary. |
| `POST /customers/:customerId/activation`                                              | Admin only                                                         | Creates login access for a legacy profile without one and returns email-delivery status or a one-time activation handoff URL.                                                                                                                                                                                                             |
| `GET /customers/:customerId`                                                          | Admin; assigned Employee with `customers:read`; owning Customer    | Customer details, configured installation charge, invoiced installation amount from an issued invoice when available, billing status, and financial summary derived from invoice/payment/allocation records.                                                                                                                                                                                |
| `PATCH /customers/:customerId`                                                        | Admin; assigned Employee with `customers:update`                   | Updates profile fields including non-negative integer-paise installation charge. Linked-account email changes use confirmation; Admin can update employee assignments.                                                                                                                                                                    |
| `PATCH /customers/:customerId/status`                                                 | Admin; assigned Employee with `customers:update`                   | Activates/deactivates the profile and linked account; deactivation revokes sessions and preserves history.                                                                                                                                                                                                                                |
| `POST /customers/:customerId/password-reset`                                          | Admin only                                                         | Sets a 6–12 character password directly; records an audit event and revokes customer sessions.                                                                                                                                                                                                                                            |
| `DELETE /customers/:customerId` | Admin | Archives the profile, suspends login, revokes sessions, and records the removal in one transaction. Repeating removal is safe. Historical records remain accessible to authorized staff. |
| `DELETE /customers/:customerId/permanent` | Admin + CSRF | Permanently removes an archived profile and its customer login. Open invoices and payment history block deletion. Voided invoices, subscription history, audit events and referral records are retained. |
| `POST /customers/:customerId/unarchive` | Admin + CSRF | Restores the profile to Active, restores its existing customer login and records the action in the audit log. |
| `GET /customers/:customerId/subscriptions`                                            | Admin; assigned Employee with `customers:read`; owning Customer    | Paginated subscription records for the customer.                                                                                                                                                                                                                                                                                          |
| `GET /customers/:customerId/invoices`                                                 | Admin; assigned Employee with `customers:read`; owning Customer    | Paginated invoice records.                                                                                                                                                                                                                                                                                                                |
| `GET /customers/:customerId/payments`                                                 | Admin; assigned Employee with `customers:read`; owning Customer    | Paginated payment records.                                                                                                                                                                                                                                                                                                                |
| `GET /customers/me`                                                                   | Customer                                                           | Own profile and financial summary; the customer ID is derived from the session.                                                                                                                                                                                                                                                           |
| `GET /customers/me/subscriptions`, `/customers/me/invoices`, `/customers/me/payments` | Customer                                                           | Paginated records for the authenticated customer's own account.                                                                                                                                                                                                                                                                           |
| `GET /customers/referrers?q=` | Admin; Employee with customer creation and subscription assignment permissions | Searches up to 20 eligible customers by name or Customer ID. Returns identifiers and display names only. |
| `POST /customers/:customerId/referral/cancel` | Admin + CSRF | Cancels the remaining complimentary period with a recorded reason before paid billing starts. |
| `PATCH /customers/:customerId/referral` | Admin + CSRF | Corrects the referrer on a legacy open offer and records the previous referrer and reason in audit history. |

To apply a referral, provide `referredByCustomerId` along with the normal customer and subscription
fields to `POST /customers`. The new customer pays for their selected plan and receives sponsored
installation. The system queues one complimentary month for the referrer.
`GET /reports/referrals` is Admin-only and accepts date and `customer` name or ID filters.

Removal records `archivedAt` on the customer and marks the profile inactive. The ordinary customer
status endpoint cannot reactivate a removed profile. Staff can still use their existing access
controls for customers who have only been temporarily deactivated.
| `POST /customers/me/email-change`                                                     | Customer                                                           | Sends a 24-hour confirmation link to the proposed new login address.                                                                                                                                                                                                                                                                      |
| `POST /customers/:customerId/email-change`                                            | Admin; assigned Employee with `customers:update`                   | Requests email change for the specified customer; new address remains pending until confirmed.                                                                                                                                                                                                                                            |
| `POST /auth/email-change/confirm`                                                     | One-time token                                                     | Confirms new address, updates the customer login/profile atomically, and revokes active sessions.                                                                                                                                                                                                                                         |
| `GET /employees/assignable`                                                           | Admin                                                              | Returns a paginated, minimal list of active employees for assignment controls.                                                                                                                                                                                                                                                            |

Customer names are uppercased by the backend on create and update. The Customer ID is generated
atomically and never changes. Existing customer IDs are preserved during backfill. Customer profile
details are read-only in the Customer Portal; profile and status changes are staff operations.
Installation-charge edits require `customers:update` and the additional
`installation-charges:update` permission for Employees. Email changes for linked accounts require a
confirmation link that expires after 24 hours; successful confirmation revokes existing sessions.
Employee assignment changes are Admin-only. The
`primaryEmployeeId`, when present, must be among the active assigned employees. Archiving is soft
and preserves linked invoices, payments, and history. Customer APIs derive customer ownership from
the authenticated session rather than client-supplied profile IDs.

## Product and service catalogue endpoints

All endpoints require an authenticated Admin or appropriately permissioned Employee. Customers are
denied. Mutating requests require the session-bound CSRF header. Employee permissions are
`products:read`, `products:create`, `products:update`, `products:archive`; category changes require
`categories:manage`. List endpoints accept `q`, filters, `page`, and `limit` and return items plus
pagination metadata.

| Method and path                     | Access                                   | Behavior                                                                                                                                              |
| ----------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /products`                     | Admin; Employee with `products:read`     | Search/filter/paginate by text, type, status, and category.                                                                                           |
| `POST /products`                    | Admin; Employee with `products:create`   | Create PHYSICAL or SERVICE item; prices are non-negative safe integer paise; PHYSICAL requires non-negative integer stock; SERVICE cannot have stock. |
| `GET /products/:productId`          | Admin; Employee with `products:read`     | Return one product and category.                                                                                                                      |
| `PATCH /products/:productId`        | Admin; Employee with `products:update`   | Update allowed catalogue fields and record before/after audit history.                                                                                |
| `PATCH /products/:productId/status` | Admin; Employee with `products:update`   | Set ACTIVE or INACTIVE.                                                                                                                               |
| `DELETE /products/:productId`       | Admin; Employee with `products:archive`  | Soft archive; historical records remain intact.                                                                                                       |
| `GET /products/:productId/history`  | Admin; Employee with `products:read`     | Paginated audit history.                                                                                                                              |
| `GET /categories`                   | Admin; Employee with `products:read`     | Search/filter/paginate categories by name, kind, status.                                                                                              |
| `POST /categories`                  | Admin; Employee with `categories:manage` | Create PRODUCT or SERVICE category.                                                                                                                   |
| `PATCH /categories/:categoryId`     | Admin; Employee with `categories:manage` | Rename an active category.                                                                                                                            |
| `DELETE /categories/:categoryId`    | Admin; Employee with `categories:manage` | Archive only when no non-archived product uses it.                                                                                                    |

Image URLs must be HTTPS and are rendered by the browser; the server does not fetch remote images.
Prices are stored as integer paise. Existing invoice line descriptions and prices are immutable
snapshots and do not change when a product is edited or archived. Subscription plans remain part of
the later subscription phase.

## Subscription management endpoints

All routes require an authenticated session and CSRF on writes. Admins have full access. Employees
need `subscriptions:read` for lists/history and `subscriptions:assign` for assignments, renewals, and
cancellation; assigned-customer scope is enforced. Customers can read only their own subscriptions.

| Method and path                              | Access                                                              | Behavior                                                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /subscriptions/plans`                   | Admin; Employee with `subscriptions:read` or `subscriptions:assign` | Lists active plans by default. Only Admin can list inactive or archived templates. |
| `POST /subscriptions/plans`                  | Admin | Create a plan with an integer-paise base price and standard or custom duration. |
| `PATCH /subscriptions/plans/:planId`         | Admin | Edit a template or set its status to `ACTIVE` or `INACTIVE`. Existing periods retain their snapshots. |
| `DELETE /subscriptions/plans/:planId`        | Admin | Archive the template and exclude it from future assignments while retaining its references. |
| `GET /subscriptions`                         | Admin; Employee with `subscriptions:read`; Customer own records     | Filter/paginate by status, customer, and upcoming expiry window.                                                               |
| `POST /subscriptions`                        | Admin; Employee with `subscriptions:assign`                         | Assign a plan if no active/upcoming period exists, calculate the period, and create/link an unpaid invoice snapshot.           |
| `POST /subscriptions/:subscriptionId/renew`  | Admin; Employee with `subscriptions:assign`                         | Idempotently create a linked next period using `renewalKey`; an optional `planId` schedules a plan change for the next period. |
| `POST /subscriptions/:subscriptionId/cancel` | Admin; Employee with `subscriptions:assign`                         | Cancel the period without deleting history or automatically refunding.                                                         |
| `GET /subscriptions/:subscriptionId/history` | Admin; assigned Employee; owning Customer                           | Read paginated immutable event history.                                                                                        |

Standard assignments calculate the price from the selected plan's base price and camera count.
For a customer-specific Custom Plan, `customPlan.amountPaise` is the final period total.
Existing clients can still supply `customPlan.pricePerCameraPaise` for camera-based custom pricing.

Statuses are UPCOMING, ACTIVE, EXPIRED, and CANCELLED. Date inputs use ISO-8601 instants; UI dates
are displayed in Asia/Kolkata. A server job reconciles expired/upcoming statuses on startup and every
five minutes. Expiry notifications are queued in-app with unique deduplication keys.

## Financial management endpoints

`GET /invoices?view=consolidated` groups open subscription charges by authorized customer and
preserves separate installation and other invoices. The resulting rows use
`documentKind: "SUBSCRIPTION_STATEMENT"`. `GET /invoices/statements/:id` returns the current
period breakdown, allocations and balance, and `GET /invoices/statements/:id/pdf` downloads the
corresponding statement. `GET /invoices/overview` provides permission-scoped dashboard totals.

Use `invoiceId: "sub-<statementId>"` in the existing UPI submission form data to pay a statement.
Staff can use `subscriptionStatementId` with the existing manual payment endpoint. Statement
payments allocate to the oldest source period first. An Admin can send explicit `allocations`
with the approval note in the existing verification decision endpoint.

All financial writes require cookie authentication plus CSRF. Admins have full access; Employees need
`invoices:create`, `payments:record`, `payments:verify`, `refunds:request`, or `finance:read` as
applicable and are restricted to assigned customers. Customers can read their own invoices,
payments, and ledger.
Amounts are integer paise. Invoice clients submit catalogue product IDs, quantities, optional
integer-paise unit-price overrides, line discounts, and optional tax-configuration IDs. The server
validates item availability and calculates every subtotal, discount, tax, total, paid amount, and
outstanding amount. Outstanding balances are never writable.

| Method and path                                      | Access                                                                             | Behavior                                                                                                                                                                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /invoices`                                     | Admin; Employee with `invoices:create`                                             | Create and number a draft or issue an invoice from active product snapshots; optional integer-paise `installationChargePaise` adds a one-time "Installation Charge" line.                                                                                   |
| `GET /invoices` | Admin, authorized assigned Employee, or owning Customer | Search invoice number, customer name or customer ID and paginate. Optional `tab=ALL\|PAID\|UNPAID\|VOID`. Unpaid includes partial payments. Only Admin can list VOID. All other views exclude VOID. Staff can still access invoice drafts. |
| `GET /invoices/:invoiceId`                           | Admin; assigned Employee with finance/invoice permission; owning Customer          | Read immutable item/customer snapshots, calculated balance, and allocation/payment history.                                                                                                                                                                 |
| `POST /invoices/:invoiceId/issue`                    | Admin; assigned Employee with `invoices:create`                                    | Issue a draft; checks stock and records an audit event.                                                                                                                                                                                                     |
| `POST /invoices/:invoiceId/void` | Admin | Void an unpaid draft or issued invoice with a mandatory reason. Audits the actor and time. Payment allocations and pending verification block voiding. |
| `POST /invoices/:invoiceId/reissue` | Admin | Reissue a voided subscription invoice with its original installation and tax snapshots. The original remains VOID. Retries return the same replacement. |
| `GET /invoices/:invoiceId/pdf` | Admin, authorized assigned Employee, or owning Customer for eligible legacy invoices | Branded PDF. Admin can download the original VOID document, clearly marked VOID. Drafts and customer balance PDFs follow existing restrictions. Use `?inline=1` to print. |
| `POST /payments`                                     | Admin; Employee with `payments:record`                                             | Record CASH or BANK_TRANSFER as SUCCEEDED or FAILED; idempotency key required. Customer UPI submissions must use the verification workflow below.                                                                                                           |
| `GET /payments/collection-overview` | Admin; Employee with `finance:read` | Returns all-time, today and month-to-date collection totals in integer-paise strings and paginated successful payment rows. Employees see successful, non-sandbox payments for assigned customers. Filter records with `period` values `all`, `today`, `month` and `custom`. A custom range requires inclusive IST dates `from` and `to` in YYYY-MM-DD format. |
| `GET /payments` | Admin, assigned Employee with `finance:read`, or owning Customer | Payment history. Optional `view=collections` returns successful payments only, with FIFO subscription and installation breakdown, plus other or advance amounts. |
| `GET /payments/:paymentId`                           | Admin; assigned Employee; owning Customer                                          | Read a payment and invoice allocations for receipt/refund context.                                                                                                                                                                                          |
| `GET /payments/:paymentId/receipt.pdf`               | Admin; assigned Employee with `finance:read` or `payments:verify`; owning Customer | Streams a separate receipt PDF only for successful payments; UPI receipts require staff verification. Captured invoice-balance snapshots are shown when available; legacy balances are not reconstructed.                                                   |
| `POST /payments/submissions`                         | Owning Customer + CSRF                                                             | Multipart submission of invoice ID, claimed integer-paise amount, UTR, payment date, and optional JPEG/PNG/WebP proof (maximum 2 MB). Starts as `PENDING_VERIFICATION`; does not create a ledger entry.                                                     |
| `GET /payments/submissions`                          | Admin; Employee with `payments:verify`; Customer own                               | Lists pending verification items for staff or the caller's own submissions for customers. Employees are limited to assigned customers.                                                                                                                      |
| `GET /payments/submissions/:submissionId/proof`      | Owning Customer; Admin; Employee with `payments:verify` and assignment             | Streams an optional proof image without exposing it publicly or returning its bytes in JSON.                                                                                                                                                                |
| `PATCH /payments/submissions/:submissionId/decision` | Admin; Employee with `payments:verify` and assignment + CSRF                       | Requires an internal note and an explicit staff-verified amount for approval. Approval transactionally records and allocates UPI payment; rejection creates no ledger entry.                                                                                |
| `GET /ledger/:customerId`                            | Admin; assigned Employee; owning Customer                                          | Reconciled invoice, payment, refund and balance history.                                                                                                                                                                                                    |
| `POST /refunds`                                      | Admin; Employee with `refunds:request`                                             | Request a refund; requires invoice association for allocated payments.                                                                                                                                                                                      |
| `GET /refunds`                                       | Admin                                                                              | Read refund history and approval queue.                                                                                                                                                                                                                     |
| `PATCH /refunds/:refundId/decision`                  | Admin                                                                              | Approve/process or reject pending refund. Processed refunds reduce net allocation; payment rows remain unchanged.                                                                                                                                           |
| `GET /tax-configurations`                            | Admin/Employee with `finance:read` or `invoices:create`                            | List active configurable rate/mode entries.                                                                                                                                                                                                                 |
| `POST /tax-configurations`                           | Admin                                                                              | Configure generic inclusive/exclusive rate in basis points. This does not certify GST compliance.                                                                                                                                                           |

Invoice numbering uses an atomic Asia/Kolkata monthly counter. Manual payment idempotency keys and
UPI transaction references are unique; reusing a key/reference with different request data returns
conflict. Financial writes use MongoDB transactions.
Invoices snapshot Customer ID, customer contact, shop name, and billing address (defaulted from the saved shop address and editable on that invoice) and each catalogue item's name, description, unit price,
line discount, and tax configuration. Tax is optional and never presumed; configured tax is clearly
marked pending accountant/client approval until the Business Decision Log is updated. The invoice
detail screen shares a print-friendly A4 layout, while its print styles keep table headings and rows
together where possible.
Expiry/overdue checks run on startup and every five minutes. Tax settings remain subject to the
accountant/client decisions in the Business Decision Log. Live payment processing is not enabled.

## Planned API areas

The paths below define module ownership and intended capability only. Detailed methods, payloads,
authorization matrices, pagination, and status transitions will be specified with each feature.

| Area                                              | Planned responsibility                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `/auth`, `/users`                                 | Login/session lifecycle, legacy invitation acceptance, first-login password setup, current identity |
| `/customers`                                      | Customer records, assigned employees, profile and ledger views                                      |
| `/employees`                                      | Employee records, permissions, primary/additional customer assignments                              |
| `/categories`, `/products`, `/services`, `/plans` | Catalogue and subscription plan administration                                                      |
| `/subscriptions`                                  | Assignment, period history, renewal, cancellation and expiry views                                  |
| `/invoices`                                       | Invoice lifecycle, line-item snapshots, PDF/receipt access                                          |
| `/payments`, `/payment-allocations`, `/refunds`   | Manual payments, customer UPI submissions, verified allocations, advances, reversals/refunds        |
| `/notifications`                                  | In-app/email reminder preferences and delivery status                                               |
| `/reports`                                        | Collection, outstanding, sales and subscription summaries                                           |
| `/settings`, `/audit-logs`                        | Approved business settings and sensitive-action traceability                                        |

## Cross-cutting API rules

- Validate request parameters, body, and query data at the boundary; do not pass unvalidated input
  directly into database filters.
- Protected handlers enforce role and permission plus record ownership or employee assignment.
- Customer-scoped endpoints derive the customer from the authenticated principal.
- Financial writes use integer paise, immutable transaction records, approved allocation rules,
  audit entries, and idempotency. Customer UPI submissions remain pending until staff verifies
  receipt; browser-submitted amounts never directly mark an invoice paid.
- Never return password hashes, invitation secrets, JWTs, gateway credentials, or internal stack
  traces.
- GST/tax fields and invoice behavior remain subject to accountant/client approval; no unapproved
  rates or legal invoice claims may be encoded.
- Request validation uses Zod at the HTTP boundary. Validation errors use HTTP `400` and return a
  safe list of field paths and messages. Unknown routes use `404`; unexpected errors use a generic
  `500` response. Responses do not include stacks or database connection details.
- Helmet supplies security headers. Credentialed CORS accepts only configured origins, and `/api`
  routes are rate limited. Request logs include generated request IDs and redact authorization and
  cookie headers.
- Passwords are validated at 6–12 characters and bcrypt-hashed. Password hashes are selected
  explicitly only for credential verification and are never serialized to API responses.
  Authentication role is loaded from MongoDB for every request; role values supplied by a client
  are ignored.
- Employees require the relevant permission and an active customer assignment for protected
  customer-scoped records. Employees with `customers:create` may create customer profiles but may
  not create or manage customer passwords; only Admin may archive one.
  Customer record access is limited to the authenticated customer's own
  account. Admin access still passes authentication and account status checks.

See [Database and Environment Guide](database-and-environment.md) for MongoDB setup and exact
environment variables.

## Pending contract decisions

Some authentication delivery, GST fields, and report definitions remain
subject to the documented business decisions. See [Business Decision Log](business-decisions.md).

## Customer UPI payment verification

The customer portal displays the client-provided static QR image at
`client/public/images/virtual-raksha-kavach-upi-qr.jpeg`, the payee `VIRTUAL RAKSHA KAVACH`, and
the UPI ID `virtualrakshakavach@aubank`. Preserve the supplied image as-is; do not generate,
replace, crop, or distort it. For a customer invoice with an outstanding balance, the invoice
response includes a UPI deep link generated on the server from the current balance and invoice
number. The customer page shows invoice and customer totals, allows copying the UPI ID, and offers
the native UPI app link with the QR and UPI ID as fallback. App opening depends on device/browser
support and is not guaranteed.

After the customer selects “I Have Paid”, they can submit the UTR, claimed amount, payment date,
and optional screenshot. A successful submission displays its submission time, pending status, and
the expected verification window of up to 30 minutes. After 30 minutes, the page displays the
contact-assistance message while leaving the submission pending; there is no automatic approval or
rejection.

Customer submissions are stored as `PENDING_VERIFICATION`. The customer cannot approve or edit a
submission, and the customer-provided amount is only a claim. Admins and Employees with
`payments:verify` can review pending submissions; Employees see only assigned customers. Approval
requires the verifier to enter the amount actually confirmed, checks the current invoice balance,
then atomically creates the official UPI payment, allocation, invoice status update, audit history,
and notification. Rejection records the internal note and audit event without creating a payment.
Unique normalized transaction-reference indexes reject duplicate submissions. Proof images are
authenticated, ownership-scoped, validated by content signature, and limited to 2 MB.

The approved amount may be less than the submitted claim to support partial payment. An amount
greater than the current outstanding balance is rejected; staff must verify and correct any
overpayment outside this invoice workflow rather than silently create excess balance.
Legacy Razorpay payment/order/webhook records remain in their historical collections; gateway
checkout, verification, webhook routes, and runtime credentials have been removed.

## Employee and customer portals

Portal pages use separate employee/customer navigation shells. Both are protected by role-specific client routes, while the API derives identity from the authenticated session and limits all customer records to the customer's own profile or an employee's assigned customers and granted permissions. The dashboards use paginated customer, subscription, invoice, payment, ledger, and notification APIs; empty or failed API responses are shown as such, with no synthetic customer/account totals.

| Method and path                               | Access                                                            | Behavior                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /employees/me`                           | Authenticated Employee                                            | Returns the signed-in employee's own profile and server-managed permissions.                                        |
| `POST /auth/change-password`                  | Any authenticated role + CSRF                                     | Verifies current password, stores a bcrypt hash of the new password, revokes all sessions, and clears auth cookies. |
| `GET /customers/me` and `/customers/me/:kind` | Owning Customer                                                   | Returns profile/financial summary and that customer's subscriptions, invoices, or payment history.                  |
| `GET /payments/:paymentId/receipt.pdf`        | Owning Customer; Admin; assigned Employee with receipt permission | Streams a receipt only for a successful, accessible payment; UPI submissions must be approved first.                |

Employee profile details are read-only to the employee; the self-service `PATCH /employees/me` route is not available. Admins can manually set employee and customer passwords; employees and customers can change only their own password with current-password verification. Public forgotten-password/reset-token flows are not available. Employee customer profile creation, profile updates, payment recording, invoice visibility, and subscription access remain controlled by server permissions and assignment checks. Customer profile details are read-only in the portal; customers can still request a verified login email change. The portals no longer expose a My Products/Product catalogue screen. Product records and APIs remain for invoice item selection; invoice snapshots and historical financial records are retained. The customer Payments section reads only the authenticated customer's invoices, payment records, and UPI submissions; each Pay Now action opens that invoice's existing UPI instructions and payment-submission flow.
Dates display in Asia/Kolkata, and the portal provides loading, retry, and empty states.

## Reports and notification delivery

Reports use server-side MongoDB aggregations. The caller's authenticated role determines data scope:
customers cannot access management reports; employees require `finance:read` and are restricted to
assigned customers and their own recorded collections; employee-performance and delivery-status
reports are Admin-only. Date values are ISO calendar dates interpreted in `Asia/Kolkata`. The
default range is the last 30 days; ranges are limited to 10 years. `format=csv` exports up to 10,000
rows and neutralizes spreadsheet formulas.

| Method and path                      | Access                              | Behavior                                                                          |
| ------------------------------------ | ----------------------------------- | --------------------------------------------------------------------------------- |
| `GET /reports/collections`           | Admin; Employee with `finance:read` | Successful payment collection grouped by `period=daily                            | weekly | monthly`; exact integer-paise totals. |
| `GET /reports/outstanding`           | Admin; Employee with `finance:read` | Current outstanding after successful allocations and processed invoice refunds.   |
| `GET /reports/overdue-invoices`      | Admin; Employee with `finance:read` | Paginated non-zero overdue invoices, filtered by due date.                        |
| `GET /reports/product-sales`         | Admin; Employee with `finance:read` | Paginated quantity and sales from immutable invoice line snapshots.               |
| `GET /reports/subscriptions`         | Admin; Employee with `finance:read` | Paginated active, expired, or upcoming renewal periods, filtered by end date.     |
| `GET /reports/employee-performance`  | Admin                               | Successful manually recorded payments grouped by active employee and date range.  |
| `GET /reports/refunds`               | Admin; Employee with `finance:read` | Paginated refund records and exact totals grouped by refund status.               |
| `GET /reports/notification-delivery` | Admin                               | Paginated delivery records without message bodies, grouped by channel and status. |
| `GET /notifications`                 | Authenticated user                  | Lists only the authenticated user's in-app notifications and delivery status.     |

Report queries accept `from`, `to`, `page`, `limit`, and `format=json|csv`. Collections also accept
`period`; subscription queries accept `status=ACTIVE|EXPIRED|UPCOMING`. Financial totals use MongoDB
Decimal128 accumulators and are returned as paise strings. Outstanding is `max(0, invoice total -
successful allocation + processed refund)`.

Scheduled notifications cover upcoming/expired subscriptions, invoice generation, subscription
renewal, successful payment, and overdue invoices. Event keys include the entity and recipient, with
a unique index to prevent duplicate deliveries. In-app notifications and configured email messages
use a delivery queue with attempt counts, sent timestamps, safe error codes, retry backoff, and
terminal `FAILED` status after five attempts. The delivery worker runs on startup and every minute;
stale worker leases are recovered on the next pass.

## Admin business insights

All three GET routes run under the existing authenticated reports router with an additional ADMIN role check and private, no-store responses. No dashboard request changes subscription state, sends notifications, or touches the staff activity heartbeat.

- `/api/v1/reports/insights/search?q=...` returns up to six matching customers and six invoice matches. Complete SUB or VRK payment invoice references can also resolve directly.
- `/api/v1/reports/insights/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&group=day` returns current account, coverage, pending submission and open balance metrics, selected-period flows, previous equal-length period totals, chart points, recent events and the first 20 upcoming expiries. Group is day, week or month.
- `/api/v1/reports/insights/records` accepts the same dates, source, filter, search, customer, employee, method, status, plan, sort, order and page. Sources include billing, payments, pending, rejected, refunds, outstanding, customers, subscriptions, activity and salaries. JSON pages contain 20 rows with matching totals. CSV, XLSX and PDF exports use the same validated filters, capped at 5,000 matches. Dates use inclusive India calendar days. Range-independent lists always describe current state.

See [dashboard delivery notes](admin-insights.md) for definitions and test coverage.

## Camera management

See [Camera management](camera-management.md) for role scopes, storage, report filters and streaming rollout.
